# Root-level entry point for test-harness/ operations. Modeled directly
# on opencode-model-eval's own Makefile (same delegating-front-door
# philosophy: every target here calls a script/command that already
# exists elsewhere in this repo -- docker-compose.yml, terraform/,
# scripts/*.ts, capture.sh -- this file adds no new logic of its own),
# rescoped to what this harness actually has. No eval/auth/jupyter/
# git-workspace targets -- those are model-eval-specific, don't exist
# here.
#
# Usage:
#   make help                 -- list targets
#   make check-deps           -- verify host requirements (REQUIREMENTS.md)
#   make check-deps TERRAFORM=1  -- also check the Terraform path
#   make test                 -- run every real test suite (main plugin +
#                                 this harness's own scripts), plus the
#                                 plugin-snapshot sync check
#   make build                -- docker compose build (all services)
#   make interactive           -- manual TESTPLAN.md session (docker
#                                  compose run --rm opencode)
#   make server-up              -- start the persistent opencode server
#   make server-down             -- stop everything
#   make client MODEL=deepseek/deepseek-v4-pro
#                                 -- scripted session against the server
#                                    (auto-runs select-model.ts if MODEL
#                                    is omitted)
#   make capture                 -- snapshot store state (capture.sh)
#   make tf-init / tf-plan / tf-apply / tf-destroy / tf-output
#                                 -- Terraform path, same semantics as
#                                    model-eval's own (tf-apply/tf-destroy
#                                    default to interactive confirmation;
#                                    AUTO_APPROVE=1 skips it)

.PHONY: help check-deps test build interactive server-up server-down \
        server-logs client capture tf-init tf-plan tf-apply tf-destroy tf-output

help:
	@echo "make check-deps                     verify host requirements"
	@echo "make check-deps TERRAFORM=1          also check the Terraform path"
	@echo "make test                            run every real test suite + snapshot sync check"
	@echo "make build                           docker compose build (all services)"
	@echo "make interactive                     manual TESTPLAN.md session"
	@echo "make server-up                       start the persistent opencode server"
	@echo "make server-down                     stop everything"
	@echo "make client MODEL=provider/id        scripted session against the server"
	@echo "make client                          same, auto-picks a model via select-model.ts"
	@echo "make capture                         snapshot store state (capture.sh)"
	@echo "make tf-init                         terraform init"
	@echo "make tf-plan                         terraform plan (runs tf-init first)"
	@echo "make tf-apply                        terraform apply (interactive confirm)"
	@echo "make tf-apply AUTO_APPROVE=1          terraform apply -auto-approve"
	@echo "make tf-destroy                      terraform destroy (interactive confirm)"
	@echo "make tf-destroy AUTO_APPROVE=1        terraform destroy -auto-approve"
	@echo "make tf-output                       terraform output"

check-deps:
	@bash scripts/check-requirements.sh $(if $(TERRAFORM),--terraform)

# "Actual testing", not just typechecking: runs the main plugin's own
# real test suite (one directory up), this harness's own script tests,
# and confirms the plugin snapshot baked into the Docker image is still
# byte-identical to the real thing -- the same three checks
# apply-batch-N.sh scripts already run before delivery, available here
# as a single local command instead of only inside a delivery script.
test:
	@echo "=== main plugin test suite ==="
	@cd .. && node --experimental-strip-types --test tests/*.test.ts
	@echo ""
	@echo "=== test-harness scripts test suite ==="
	@cd scripts && node --experimental-strip-types --test tests/*.test.ts
	@echo ""
	@echo "=== plugin snapshot sync check ==="
	@diff -rq .opencode/plugins ../.opencode/plugins && echo "in sync"

build:
	cd docker && docker compose build

interactive:
	cd docker && docker compose run --rm opencode

server-up:
	cd docker && docker compose build server
	cd docker && docker compose up -d server

server-down:
	cd docker && docker compose down

server-logs:
	cd docker && docker compose logs -f server

# MODEL is optional: if unset, resolves it live via select-model.ts
# first (same auto-select-or-explicit split as model-eval's own `make
# eval MODEL=...` pattern) and passes the result through.
client:
	@if [ -z "$(MODEL)" ]; then \
		echo "No MODEL given -- auto-selecting via select-model.ts..." >&2; \
		RESOLVED="$$(node --experimental-strip-types scripts/select-model.ts)"; \
		echo "Selected: $$RESOLVED" >&2; \
		PROVIDER="$${RESOLVED%%/*}"; \
		MODELID="$${RESOLVED#*/}"; \
	else \
		PROVIDER="$(word 1,$(subst /, ,$(MODEL)))"; \
		MODELID="$(word 2,$(subst /, ,$(MODEL)))"; \
	fi; \
	cd docker && OPENCODE_MODEL_PROVIDER="$$PROVIDER" OPENCODE_MODEL_ID="$$MODELID" docker compose run --rm client

capture:
	./capture.sh

tf-init:
	cd docker/terraform && terraform init

tf-plan: tf-init
	cd docker/terraform && terraform plan

# No -auto-approve by default, same reasoning as model-eval's own
# Makefile: an interactive confirmation shouldn't be skipped just
# because it's wrapped in a make target unless explicitly opted into.
tf-apply: tf-init
	cd docker/terraform && terraform apply $(if $(AUTO_APPROVE),-auto-approve)

tf-destroy: tf-init
	cd docker/terraform && terraform destroy $(if $(AUTO_APPROVE),-auto-approve)

tf-output:
	cd docker/terraform && terraform output
