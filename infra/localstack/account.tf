# Explicit local STS identity check, separate from provider auto-discovery.
data "aws_caller_identity" "local" {
  lifecycle {
    postcondition {
      condition     = self.account_id == "000000000000"
      error_message = "Refusing infrastructure changes outside LocalStack account 000000000000."
    }
  }
}
