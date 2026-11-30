output "resource_prefix" {
  description = "Namespace of resources managed by this state."
  value       = var.resource_prefix
}

output "table_name" {
  description = "DynamoDB store table (application data is not managed by Terraform)."
  value       = aws_dynamodb_table.store.name
}

output "bucket_name" {
  description = "S3 assets bucket; Terraform never owns its objects."
  value       = aws_s3_bucket.assets.bucket
}

output "queue_name" {
  description = "SQS orders queue."
  value       = aws_sqs_queue.orders.name
}

output "queue_url" {
  description = "Queue URL pinned to the chosen loopback origin, not LocalStack's generated DNS hostname."
  value       = "${var.localstack_endpoint}/000000000000/${aws_sqs_queue.orders.name}"
}

output "localstack_endpoint" {
  description = "Validated local-only service endpoint."
  value       = var.localstack_endpoint
}
