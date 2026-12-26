data "oci_identity_availability_domains" "ads" {
  compartment_id = var.compartment_ocid
}

data "oci_core_images" "ubuntu_images" {
  compartment_id           = var.compartment_ocid
  operating_system         = var.operating_system
  operating_system_version = var.operating_system_version
  shape                    = var.instance_shape
  sort_by                  = "TIMECREATED"
  sort_order               = "DESC"

  filter {
    name   = "state"
    values = ["AVAILABLE"]
  }
}

# Generate a secure pre-shared token for K3s nodes to communicate
resource "random_password" "k3s_token" {
  length  = 64
  special = false
}

# ─── CONTROL-PLANE NODE (K3s Master) ───────────────────────────────────────────
# Default specs: 1 OCPU, 4GB RAM — OCI A1.Flex Always Free
# Zero-trust ingress: Cloudflare Tunnel handles all external web traffic; no public 80/443,
# no retired ingress-nginx, and no unused cert-manager installed.
resource "oci_core_instance" "linksnap_frontend_node" {
  availability_domain = data.oci_identity_availability_domains.ads.availability_domains[0].name
  compartment_id      = var.compartment_ocid
  display_name        = "linksnap-k3s-frontend"
  shape               = var.instance_shape

  shape_config {
    ocpus         = var.frontend_ocpus
    memory_in_gbs = var.frontend_memory_in_gbs
  }

  create_vnic_details {
    subnet_id        = oci_core_subnet.public_subnet.id
    display_name     = "frontend-vnic"
    assign_public_ip = true
  }

  source_details {
    source_type             = "image"
    source_id               = data.oci_core_images.ubuntu_images.images[0].id
    boot_volume_size_in_gbs = 50
  }

  metadata = {
    ssh_authorized_keys = var.ssh_public_key
    user_data = base64encode(<<-EOF
#!/bin/bash
set -euo pipefail
exec >> /var/log/k3s-cloud-init.log 2>&1
echo "[$(date)] Starting LinkSnap Control-Plane Node cloud-init..."

# 1. Install iptables-persistent and open ONLY required cluster/control-plane ports
# NOTE: OCI Ubuntu images include a default INPUT REJECT rule. Flannel VXLAN (UDP 8472)
# and Kubelet (TCP 10250) MUST be allowed within VCN 10.0.0.0/16 for cross-node pod comms & HPA.
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y iptables-persistent netfilter-persistent curl

iptables -I INPUT 6 -m state --state NEW -p tcp --dport 6443 -j ACCEPT
iptables -I INPUT 6 -s 10.0.0.0/16 -p udp --dport 8472 -j ACCEPT
iptables -I INPUT 6 -s 10.0.0.0/16 -m state --state NEW -p tcp --dport 10250 -j ACCEPT
netfilter-persistent save

# 2. Detect public IP so K3s server TLS cert includes it as a SAN for remote kubectl
PUBLIC_IP=$(curl -sf --max-time 5 https://api.ipify.org || true)
TLS_SAN_ARG=""
if [[ -n "$PUBLIC_IP" ]]; then
  TLS_SAN_ARG="--tls-san $${PUBLIC_IP}"
fi

# 3. Install pinned K3s Server (disable Traefik; Cloudflare Tunnel is sole ingress)
echo "[$(date)] Installing K3s server (${var.k3s_version})..."
sleep 10
curl -sfL https://get.k3s.io | \
  INSTALL_K3S_VERSION="${var.k3s_version}" \
  INSTALL_K3S_EXEC="--disable traefik --write-kubeconfig-mode 600 $${TLS_SAN_ARG}" \
  K3S_TOKEN="${random_password.k3s_token.result}" \
  sh -

# 4. Wait for K3s to be fully ready
echo "[$(date)] Waiting for K3s to be Ready..."
until kubectl get nodes | grep -q ' Ready'; do
  echo "[$(date)] K3s not ready yet, retrying in 5s..."
  sleep 5
done

# 5. Provision ubuntu user kubeconfig with strict 0600 permissions (keeps 127.0.0.1 for outputs.tf)
mkdir -p /home/ubuntu/.kube
cp /etc/rancher/k3s/k3s.yaml /home/ubuntu/.kube/config
chown -R ubuntu:ubuntu /home/ubuntu/.kube
chmod 700 /home/ubuntu/.kube
chmod 600 /home/ubuntu/.kube/config

echo "[$(date)] Control-plane node cloud-init complete!"
EOF
    )
  }
}

# ─── BACKEND NODE (Primary K3s Worker / Agent) ─────────────────────────────────
# Default specs: 2 OCPUs, 12GB RAM — OCI A1.Flex Always Free
# NOTE: Private subnet — no inbound internet access; outbound routes via NAT Gateway.
#       Total A1.Flex budget used: 3 OCPUs + 16GB RAM (Always Free limit: 4 OCPUs + 24GB)
resource "oci_core_instance" "linksnap_backend_node" {
  availability_domain = data.oci_identity_availability_domains.ads.availability_domains[0].name
  compartment_id      = var.compartment_ocid
  display_name        = "linksnap-k3s-backend"
  shape               = var.instance_shape

  shape_config {
    ocpus         = var.backend_ocpus
    memory_in_gbs = var.backend_memory_in_gbs
  }

  create_vnic_details {
    subnet_id        = oci_core_subnet.private_subnet.id
    display_name     = "backend-vnic"
    assign_public_ip = false
  }

  source_details {
    source_type             = "image"
    source_id               = data.oci_core_images.ubuntu_images.images[0].id
    boot_volume_size_in_gbs = 50
  }

  metadata = {
    ssh_authorized_keys = var.ssh_public_key
    user_data = base64encode(<<-EOF
#!/bin/bash
set -euo pipefail
exec >> /var/log/k3s-cloud-init.log 2>&1
echo "[$(date)] Starting LinkSnap Backend Node cloud-init..."

# 1. Install iptables-persistent and allow internal cluster comms (Flannel VXLAN + Kubelet)
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y iptables-persistent netfilter-persistent netcat-openbsd curl

iptables -I INPUT 6 -s 10.0.0.0/16 -p udp --dport 8472 -j ACCEPT
iptables -I INPUT 6 -s 10.0.0.0/16 -m state --state NEW -p tcp --dport 10250 -j ACCEPT
netfilter-persistent save

# 2. Wait for the K3s API server on the control-plane node to be ready
echo "[$(date)] Waiting for K3s API server at ${oci_core_instance.linksnap_frontend_node.private_ip}:6443..."
until nc -z ${oci_core_instance.linksnap_frontend_node.private_ip} 6443; do
  echo "[$(date)] API server not reachable yet, retrying in 10s..."
  sleep 10
done
echo "[$(date)] K3s API server is reachable. Joining cluster (${var.k3s_version})..."

# 3. Install pinned K3s Agent matching server version and join cluster
curl -sfL https://get.k3s.io | \
  INSTALL_K3S_VERSION="${var.k3s_version}" \
  K3S_URL="https://${oci_core_instance.linksnap_frontend_node.private_ip}:6443" \
  K3S_TOKEN="${random_password.k3s_token.result}" \
  sh -

echo "[$(date)] Backend node joined K3s cluster successfully!"
EOF
    )
  }

  # Ensure control-plane boots and is assigned a private IP before backend joins
  depends_on = [oci_core_instance.linksnap_frontend_node]
}
