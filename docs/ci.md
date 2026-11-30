# Continuous integration

Two workflows deliberately have different trust and coverage boundaries. Neither deploys to real AWS.

| Workflow | Triggers | Credentials | What a successful run proves |
| --- | --- | --- | --- |
| `quality.yml` / **Quality** | Push to `main`, pull requests, manual dispatch | No repository secrets or AWS credentials | Locked dependency installation, production web build, the three explicitly listed pure unit test files, Terraform formatting/validation/mocked tests, and the current production-dependency advisory check |
| `localstack-integration.yml` / **LocalStack integration** | Manual dispatch only, restricted to `refs/heads/main` when the repository default branch is `main` | Dedicated LocalStack **CI Auth Token** | Real S3/DynamoDB/SQS emulation, Terraform apply plus application smoke, the full `npm test` suite, and both storefront/admin Chromium E2E suites |

**Quality is not full integration coverage.** `npm test` includes tests that contact LocalStack, including Terraform-mode application tests. It must not replace the explicit pure-test list in the no-secret workflow:

```sh
node --test tests/admin-ui.test.mjs tests/coupons-ui.test.mjs tests/frontend.test.mjs
```

The Terraform tests use `mock_provider`; they validate configuration and guardrails, not real service behavior. Provider installation still requires network access to the Terraform registry. The quality workflow does not apply Terraform or start an emulator.

## Enable and run real integration

1. Publish the workflows on the repository's trusted `main` default branch. Review all executable code and dependency-lockfile changes before merging: the manual workflow executes code from that branch.
2. In LocalStack, create a dedicated **CI Auth Token**, not a personal Developer Auth Token. Availability, licensing, CI usage limits, and rotation belong to your LocalStack account administration.
3. Save it in GitHub **Settings → Secrets and variables → Actions → Repository secrets** as `LOCALSTACK_AUTH_TOKEN`. Never paste it into workflow YAML, a command line, a chat, or source control. No AWS access keys are needed.
4. In **Actions → LocalStack integration → Run workflow**, select `main`. A dispatch for another branch does not enter the integration job. If the default branch is renamed, review and deliberately update the trust guard and quality push trigger.
5. Inspect the actual run and its cleanup steps. A missing or empty token on an eligible run is an explicit failure, not a skipped or successful integration test. An invalid/ineligible token also fails startup or readiness; nonempty does not mean valid.

This workflow has no PR, `pull_request_target`, or automatic push trigger. It does not expose the upstream secret to fork PRs. A fork needs its own independently configured CI token to run its own manual workflow. Protect `main`, restrict write access, and consider GitHub environment approval protections if you need an additional human approval boundary. Do not change this workflow to check out a PR head while using secrets.

## Runtime and isolation

Both workflows use GitHub-hosted `ubuntu-24.04`, Node.js **24.19.0**, and Terraform **1.17.2**. Terraform providers are installed with the committed lockfile and `-lockfile=readonly`. `init -backend=false` avoids a remote backend. State remains on the ephemeral runner and is never uploaded.

Dependencies come from `npm ci --ignore-scripts --no-audit --no-fund`. The current lockfile's only `hasInstallScript` dependency is the Darwin-only optional `fsevents`; the current Vite build does not need an esbuild postinstall. A clean Windows scratch install with scripts disabled, followed by the production build and pure tests, was verified on November 29, 2026. The Ubuntu runner execution is a separate, still-required check. If a future locked dependency requires a lifecycle script, review that requirement instead of silently removing this boundary.

The emulator is started directly with Docker, not the legacy `LocalStack/setup-localstack` action. LocalStack's current documentation says that action is no longer supported with `lstk`; direct Docker also lets this workflow pin the exact emulator image:

```text
localstack/localstack-pro@sha256:731df9eb676c93f8f03e3dc14bb0f1b96ba6e77e0b0f5c46f730189686a80f56
```

That manifest was successfully inspected against the registry on November 29, 2026 and includes Linux amd64 and arm64 images. Its digest is fixed, not a floating `latest` tag; registry access and licensed startup in GitHub Actions still need verification with the actual CI token.

Only `127.0.0.1:4566` is published. There is no Docker socket mount, persistent volume, privileged mode, public listener, or self-hosted runner. S3, DynamoDB, SQS, and STS are enabled. STS is needed for the explicit Terraform account guard. A bounded health poll requires all four services to be available/running before testing; merely having a responding HTTP port is insufficient. Subsequent Terraform, SDK, and browser operations exercise real emulator behavior.

The token is passed only to the startup step's environment and forwarded to Docker with `--env LOCALSTACK_AUTH_TOKEN`; its value is not interpolated into shell commands or given to npm, Terraform, tests, or artifact upload steps. Do not add `set -x`, container environment inspection, or unsanitized Docker logs.

## Terraform lifecycle and fixture ownership

The manual workflow applies and destroys only this exact local namespace:

```sh
terraform -chdir=infra/localstack apply -auto-approve -input=false -no-color \
  -var='resource_prefix=nexus-test-ci-' \
  -var='localstack_endpoint=http://127.0.0.1:4566'
```

The managed-mode smoke is explicitly scoped to one step:

```sh
NEXUS_INFRA_MODE=terraform NEXUS_RESOURCE_PREFIX=nexus-test-ci- \
  node scripts/verify-terraform.mjs --cleanup-assets
```

The smoke must use the Terraform-created resources, prove the application works against them, and empty only its own CI asset bucket in `finally`. It must leave the table, queue, and bucket themselves for Terraform to destroy. The bucket intentionally does not enable `force_destroy`, so leaving seeded objects behind causes a visible destroy failure. Do not point the smoke at development data.

The full `npm test`, `npm run test:e2e`, and `npm run test:e2e:admin` steps **do not inherit** `NEXUS_INFRA_MODE` or `NEXUS_RESOURCE_PREFIX`. They bootstrap their own uniquely named test fixtures rather than taking ownership of Terraform's CI resources.

Terraform destroy uses the same explicit prefix and loopback endpoint, runs with `always()` after an attempted apply (including a partially failed apply), and does not ignore failures. A separate `always()` step removes only `nexus-localstack`, even if destroy fails. Missing-container cleanup is harmless; Docker daemon/command errors are not hidden. Runner termination, hard job timeouts, or forced cancellation can prevent cleanup code from finishing; the hosted runner/container/state are still ephemeral, not persistent shared infrastructure.

## Security and artifacts

- Workflow token permissions are only `contents: read`; checkout never persists its credentials.
- Every external action uses a full verified official-repository commit SHA. No PR title, branch name, or other untrusted input is inserted into shell source.
- Workflow/ref-specific concurrency cancels obsolete same-ref runs. Jobs and slow steps have bounded timeouts. Automatic dependency caching is disabled to keep the trust boundary simple.
- Quality uploads only `dist/`, retained for seven days. This is compiled public web content, not a deployment.
- Integration uploads only the two explicitly reviewed E2E JSON reports and seven named catalog/cart/admin screenshots, retained for seven days. Reports contain check names and synthetic order summaries, not tracking tokens or authentication material. Checkout/confirmation screenshots are deliberately excluded.
- Never broaden artifact paths to the repository, all of `test-results`, `.terraform`, state/backup/plan files, logs, browser traces, storage state, cookies, passwords, CSRF tokens, or environment dumps. Re-review the report serializers and screenshots if their content changes.
- `npm audit --omit=dev` is a blocking production-dependency check against a changing advisory database. A clean result is time-specific, does not audit development dependencies, and does not prove the entire application is vulnerability-free. Registry failures also fail the step rather than silently passing.

## Verified pins and maintenance

The official GitHub release API identified the following latest stable releases, and `git ls-remote` against each official repository verified these tag commits on November 29, 2026:

| Action | Release | Full commit SHA |
| --- | --- | --- |
| `actions/checkout` | `v7.0.1` | `3d3c42e5aac5ba805825da76410c181273ba90b1` |
| `actions/setup-node` | `v7.1.0` | `949feb2413d6458794dcd2491c4babbbce0c15c1` |
| `hashicorp/setup-terraform` | `v4.0.1` | `dfe3c3f87815947d99a8997f908cb6525fc44e9e` |
| `actions/upload-artifact` | `v7.0.2` | `cf430e030ddbb5b0abf93d22962f4752f3646cd9` |

When updating, inspect official release notes, verify the new tag-to-commit mapping, review action inputs/runtime compatibility and supply-chain implications, then update both workflow files and this table. Keep versions exact; a SHA pin does not automatically receive security fixes.

Local syntax validation uses official `rhysd/actionlint` **1.7.12**, not just a generic YAML parser. The downloaded Windows amd64 archive was verified against the release's SHA-256 digest, `6e7241b51e6817ea6a047693d8e6fed13b31819c9a0dd6c5a726e1592d22f6e9`, before execution:

```sh
actionlint .github/workflows/quality.yml .github/workflows/localstack-integration.yml
```

Local actionlint passed, along with the clean no-script npm install/build, 21 pure tests, and production audit. After publication, [Quality run 46332465262](https://github.com/cris-code20/nexus-store/actions/runs/46332465262) completed successfully on GitHub-hosted Ubuntu, including provider installation, all 21 mocked Terraform checks and the web artifact upload. Locally, the full 76-test suite, both browser suites and an actual isolated Terraform/app smoke/destroy cycle also passed. **CI-token-authenticated emulator startup and the full remote integration workflow remain unexecuted until the dedicated repository secret is configured and a trusted manual run is requested.** A green Quality run is not evidence of that separate integration.

## Official references

- [GitHub workflow syntax, permissions, concurrency and dispatch](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax)
- [GitHub secure use of actions](https://docs.github.com/en/actions/reference/security/secure-use)
- [LocalStack CI best practices](https://docs.localstack.cloud/aws/ci-pipelines/best-practices/)
- [LocalStack GitHub Actions guidance](https://docs.localstack.cloud/aws/ci-pipelines/github-actions/)
- [LocalStack current full documentation source](https://docs.localstack.cloud/llms-full.txt) (used to verify the current CI-token and legacy-action guidance)
- [Terraform dependency lockfile](https://developer.hashicorp.com/terraform/language/files/dependency-lock)
- [Terraform mocked test providers](https://developer.hashicorp.com/terraform/language/tests/mocking)
- [Official actionlint releases](https://github.com/rhysd/actionlint/releases)
