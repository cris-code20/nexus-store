variable "localstack_endpoint" {
  description = "LocalStack HTTP endpoint on the fixed local port 4566."
  type        = string
  default     = "http://127.0.0.1:4566"
  nullable    = false

  validation {
    condition     = can(regex("^http://(127\\.0\\.0\\.1|localhost|\\[::1\\]):4566$", var.localstack_endpoint))
    error_message = "Use only http://127.0.0.1:4566, http://localhost:4566, or http://[::1]:4566 (no path, credentials, or trailing slash)."
  }
}

variable "resource_prefix" {
  description = "Dedicated namespace for Terraform-owned local resources; never reuse development without a separate, deliberate adoption."
  type        = string
  default     = "nexus-test-iac-"
  nullable    = false

  validation {
    condition = (
      can(regex("^nexus-(dev-|test-)[a-z0-9-]*$", var.resource_prefix)) &&
      length(var.resource_prefix) >= 10 && length(var.resource_prefix) <= 57
    )
    error_message = "Prefix must match ^nexus-(dev-|test-)[a-z0-9-]*$ and be 10-57 characters (assets/orders suffixes must fit the 63-character bucket limit)."
  }
}
