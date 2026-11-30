provider "aws" {
  region     = "us-east-1"
  access_key = "test"
  secret_key = "test"
  token      = "test"

  # Never read a user's AWS profile or instance metadata.
  shared_config_files         = []
  shared_credentials_files    = []
  skip_credentials_validation = true
  skip_metadata_api_check     = true
  # AWS provider 6.74 uses DNS-prefixed S3 Control when account auto-discovery
  # is enabled. Disable that path; the explicit STS data-source guard below
  # still checks the local account before creating any resource.
  skip_requesting_account_id = true
  sts_region                 = "us-east-1"

  s3_use_path_style      = true
  use_fips_endpoint      = false
  use_dualstack_endpoint = false
  max_retries            = 2
  retry_mode             = "standard"
  http_proxy             = ""
  https_proxy            = ""
  no_proxy               = "*"

  # Explicit endpoints take precedence over AWS_ENDPOINT_URL* environment values.
  # The explicit account guard uses STS; STS/IAM also stay on loopback.
  endpoints {
    dynamodb  = var.localstack_endpoint
    s3        = var.localstack_endpoint
    s3control = var.localstack_endpoint
    sqs       = var.localstack_endpoint
    sts       = var.localstack_endpoint
    iam       = var.localstack_endpoint
  }
}
