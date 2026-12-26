variable "tenancy_ocid" {
  description = "OCI Tenancy OCID"
  type        = string
  sensitive   = true
}

variable "user_ocid" {
  description = "OCI User OCID"
  type        = string
  sensitive   = true
}

variable "fingerprint" {
  description = "OCI API Key Fingerprint"
  type        = string
  sensitive   = true
}

variable "private_key_path" {
  description = "Path to the OCI API private key file"
  type        = string
  sensitive   = true
}

variable "region" {
  description = "OCI Region (e.g., ap-mumbai-1)"
  type        = string

  validation {
    condition     = length(var.region) > 0
    error_message = "Region must be specified."
  }
}

variable "compartment_ocid" {
  description = "OCI Compartment OCID where resources will be created"
  type        = string
  sensitive   = true
}

variable "ssh_public_key" {
  description = "Public SSH key to access the compute instances"
  type        = string
  sensitive   = true
}

variable "instance_shape" {
  description = "OCI compute shape (A1.Flex is Always Free ARM)"
  default     = "VM.Standard.A1.Flex"
  type        = string
}

variable "frontend_ocpus" {
  description = "OCPUs allocated to the K3s control-plane node"
  type        = number
  default     = 1
}

variable "frontend_memory_in_gbs" {
  description = "Memory (GB) allocated to the K3s control-plane node"
  type        = number
  default     = 4
}

variable "backend_ocpus" {
  description = "OCPUs allocated to the primary K3s backend worker node (default: 2 OCPUs)"
  type        = number
  default     = 2
}

variable "backend_memory_in_gbs" {
  description = "Memory (GB) allocated to the primary K3s backend worker node (default: 12 GB RAM)"
  type        = number
  default     = 12
}

variable "k3s_version" {
  description = "Pinned K3s release version installed on both master and worker nodes"
  type        = string
  default     = "v1.37.4+k3s1"
}

variable "operating_system" {
  description = "OS name filter for image lookup"
  default     = "Canonical Ubuntu"
  type        = string
}

variable "operating_system_version" {
  description = "OS version filter for image lookup (Ubuntu 24.04 LTS)"
  default     = "24.04"
  type        = string
}

variable "kubectl_access_cidr" {
  description = "CIDR allowed to reach the K8s API on port 6443. Default is VPC-internal ONLY — set to your static admin IP (/32) or VPN/tunnel CIDR in terraform.tfvars; never use 0.0.0.0/0 in production."
  type        = string
  default     = "10.0.0.0/16"
}

variable "ssh_admin_cidr" {
  description = "CIDR allowed to reach SSH on port 22. Default is VPC-internal ONLY — set to your static admin IP (/32) in terraform.tfvars; never leave 0.0.0.0/0 open."
  type        = string
  default     = "10.0.0.0/16"
}
