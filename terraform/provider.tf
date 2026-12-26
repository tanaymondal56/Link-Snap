terraform {
  # Pin Terraform core version for reproducible plan/apply behaviour
  required_version = "~> 1.9"

  required_providers {
    oci = {
      source  = "oracle/oci"
      version = "~> 10.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }

  # ── Remote state (RECOMMENDED — uncomment after creating the bucket) ──
  # Local state stores sensitive outputs (k3s_token, instance IPs) in plaintext
  # on disk with no locking. Migrate to an OCI Object Storage bucket via its
  # S3-compatibility layer and supply credentials via AWS_ACCESS_KEY_ID /
  # AWS_SECRET_ACCESS_KEY environment variables (never hardcode keys here):
  #
  # backend "s3" {
  #   bucket                      = "linksnap-terraform-state"
  #   key                         = "infra/terraform.tfstate"
  #   region                      = "ap-mumbai-1"
  #   endpoints                   = { s3 = "https://<namespace>.compat.objectstorage.ap-mumbai-1.oraclecloud.com" }
  #   skip_credentials_validation = true
  #   skip_region_validation      = true
  #   skip_metadata_api_check     = true
  #   use_path_style              = true
  # }
}

provider "oci" {
  tenancy_ocid     = var.tenancy_ocid
  user_ocid        = var.user_ocid
  fingerprint      = var.fingerprint
  private_key_path = var.private_key_path
  region           = var.region
}
