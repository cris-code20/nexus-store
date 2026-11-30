# Infrastructure only. Application seeds, sessions, orders and uploaded objects
# must never be declared here or copied into Terraform state.
resource "aws_dynamodb_table" "store" {
  depends_on   = [data.aws_caller_identity.local]
  name         = "${var.resource_prefix}store"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "pk"

  attribute {
    name = "pk"
    type = "S"
  }

  attribute {
    name = "kind"
    type = "S"
  }

  # Sparse by design: only application items carrying kind enter this index.
  global_secondary_index {
    name            = "outbox"
    projection_type = "ALL"

    key_schema {
      attribute_name = "kind"
      key_type       = "HASH"
    }
    key_schema {
      attribute_name = "pk"
      key_type       = "RANGE"
    }
  }

  timeouts {
    create = "3m"
    update = "3m"
    delete = "3m"
  }
}

resource "aws_s3_bucket" "assets" {
  depends_on    = [data.aws_caller_identity.local]
  bucket        = "${var.resource_prefix}assets"
  force_destroy = false

  timeouts {
    create = "3m"
    update = "3m"
    delete = "3m"
  }
}

resource "aws_sqs_queue" "orders" {
  depends_on                 = [data.aws_caller_identity.local]
  name                       = "${var.resource_prefix}orders"
  visibility_timeout_seconds = 15
  message_retention_seconds  = 345600

  timeouts {
    create = "3m"
    update = "3m"
    delete = "3m"
  }
}
