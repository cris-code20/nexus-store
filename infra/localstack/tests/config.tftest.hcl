# Configuration-only tests. The mock provider does not contact LocalStack.
mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = {
      account_id = "000000000000"
      arn        = "arn:aws:iam::000000000000:root"
      user_id    = "local-test"
    }
  }
}

run "reject_foreign_account" {
  command = plan
  override_data {
    target = data.aws_caller_identity.local
    values = {
      account_id = "111111111111"
    }
  }
  expect_failures = [data.aws_caller_identity.local]
}

run "resource_contract" {
  command = plan

  assert {
    condition     = aws_dynamodb_table.store.billing_mode == "PAY_PER_REQUEST" && aws_dynamodb_table.store.hash_key == "pk"
    error_message = "Store must be on-demand with pk as its HASH key."
  }
  assert {
    condition = (
      length(aws_dynamodb_table.store.attribute) == 2 &&
      length([for a in aws_dynamodb_table.store.attribute : a if a.name == "pk" && a.type == "S"]) == 1 &&
      length([for a in aws_dynamodb_table.store.attribute : a if a.name == "kind" && a.type == "S"]) == 1
    )
    error_message = "Only pk and kind string key attributes belong in the schema."
  }
  assert {
    condition = (
      length(aws_dynamodb_table.store.global_secondary_index) == 1 &&
      try(one(aws_dynamodb_table.store.global_secondary_index).name == "outbox", false) &&
      try(length(one(aws_dynamodb_table.store.global_secondary_index).key_schema) == 2, false) &&
      try(length([for k in one(aws_dynamodb_table.store.global_secondary_index).key_schema : k if k.attribute_name == "kind" && k.key_type == "HASH"]) == 1, false) &&
      try(length([for k in one(aws_dynamodb_table.store.global_secondary_index).key_schema : k if k.attribute_name == "pk" && k.key_type == "RANGE"]) == 1, false) &&
      try(one(aws_dynamodb_table.store.global_secondary_index).projection_type == "ALL", false)
    )
    error_message = "Sparse outbox GSI must use kind HASH / pk RANGE with ALL projection."
  }
  assert {
    condition     = aws_s3_bucket.assets.bucket == "nexus-test-iac-assets" && aws_s3_bucket.assets.force_destroy == false
    error_message = "Default bucket must be isolated and must never force-delete objects."
  }
  assert {
    condition     = aws_sqs_queue.orders.visibility_timeout_seconds == 15 && aws_sqs_queue.orders.message_retention_seconds == 345600
    error_message = "Orders queue requires visibility 15s and retention 345600s."
  }
}

run "output_contract" {
  command = plan
  variables {
    resource_prefix     = "nexus-test-contract-"
    localstack_endpoint = "http://localhost:4566"
  }
  assert {
    condition = (
      output.resource_prefix == "nexus-test-contract-" &&
      output.table_name == "nexus-test-contract-store" &&
      output.bucket_name == "nexus-test-contract-assets" &&
      output.queue_name == "nexus-test-contract-orders" &&
      output.queue_url == "http://localhost:4566/000000000000/nexus-test-contract-orders" &&
      output.localstack_endpoint == "http://localhost:4566"
    )
    error_message = "All public outputs must follow the chosen prefix and literal loopback endpoint."
  }
}

run "reject_real_aws_endpoint" {
  command = plan
  variables {
    localstack_endpoint = "https://s3.amazonaws.com"
  }
  expect_failures = [var.localstack_endpoint]
}

run "reject_unowned_prefix" {
  command = plan
  variables {
    resource_prefix = "production-"
  }
  expect_failures = [var.resource_prefix]
}

run "reject_external_host" {
  command = plan
  variables {
    localstack_endpoint = "http://example.com:4566"
  }
  expect_failures = [var.localstack_endpoint]
}

run "reject_real_aws_http" {
  command = plan
  variables {
    localstack_endpoint = "http://s3.amazonaws.com:4566"
  }
  expect_failures = [var.localstack_endpoint]
}

run "reject_https_loopback" {
  command = plan
  variables {
    localstack_endpoint = "https://127.0.0.1:4566"
  }
  expect_failures = [var.localstack_endpoint]
}

run "reject_wrong_port" {
  command = plan
  variables {
    localstack_endpoint = "http://127.0.0.1:443"
  }
  expect_failures = [var.localstack_endpoint]
}

run "reject_embedded_credentials" {
  command = plan
  variables {
    localstack_endpoint = "http://test:***@localhost:4566"
  }
  expect_failures = [var.localstack_endpoint]
}

run "reject_url_path" {
  command = plan
  variables {
    localstack_endpoint = "http://localhost:4566/"
  }
  expect_failures = [var.localstack_endpoint]
}

run "reject_loopback_lookalike" {
  command = plan
  variables {
    localstack_endpoint = "http://localhost.attacker.test:4566"
  }
  expect_failures = [var.localstack_endpoint]
}

run "reject_ipv4_lookalike" {
  command = plan
  variables {
    localstack_endpoint = "http://127.0.0.1.attacker.test:4566"
  }
  expect_failures = [var.localstack_endpoint]
}

run "reject_query" {
  command = plan
  variables {
    localstack_endpoint = "http://127.0.0.1:4566?host=aws"
  }
  expect_failures = [var.localstack_endpoint]
}

run "reject_uppercase_prefix" {
  command = plan
  variables {
    resource_prefix = "nexus-test-INVALID-"
  }
  expect_failures = [var.resource_prefix]
}

run "reject_dotted_prefix" {
  command = plan
  variables {
    resource_prefix = "nexus-test-bad.name-"
  }
  expect_failures = [var.resource_prefix]
}

run "reject_slash_prefix" {
  command = plan
  variables {
    resource_prefix = "nexus-test-bad/name-"
  }
  expect_failures = [var.resource_prefix]
}

run "reject_overlong_prefix" {
  command = plan
  variables {
    resource_prefix = "nexus-test-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  }
  expect_failures = [var.resource_prefix]
}

run "reject_empty_prefix" {
  command = plan
  variables {
    resource_prefix = ""
  }
  expect_failures = [var.resource_prefix]
}

run "accept_ipv6_and_maximum_prefix" {
  command = plan
  variables {
    localstack_endpoint = "http://[::1]:4566"
    resource_prefix     = "nexus-test-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  }
  assert {
    condition     = length(output.bucket_name) == 63 && output.localstack_endpoint == "http://[::1]:4566"
    error_message = "The maximum valid prefix and IPv6 loopback must be accepted."
  }
}

run "accept_development_name_without_adoption" {
  # Mock-only: this must NEVER be a live apply or an import.
  command = plan
  variables {
    resource_prefix = "nexus-dev-"
  }
  assert {
    condition     = output.table_name == "nexus-dev-store"
    error_message = "A deliberate separate-state adoption can describe the existing schema."
  }
}
