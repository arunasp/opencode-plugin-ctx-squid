# Layout reminder: this file lives at docker/terraform/main.tf.
# The Dockerfile is at docker/Dockerfile (one level up).
# The build context (where COPY .opencode/, src/, etc. resolve from) is
# the harness root, two levels up from here — same context Compose uses
# via its `context: ..` from inside docker/.

locals {
  # pathexpand resolves "~" to the current user's actual home directory —
  # a real Terraform builtin, not a shell trick, so this works regardless
  # of what HOME happens to be set to in the environment terraform itself
  # runs in.
  default_host_auth_dir = pathexpand("~/.local/share/opencode")

  # Auto-detect: does a real opencode auth.json already exist on this
  # host? If var.host_auth_dir was set explicitly, that always wins —
  # this detection only applies to the default/auto case.
  detected_auth_json  = "${local.default_host_auth_dir}/auth.json"
  host_auth_available = var.host_auth_dir == "" && fileexists(local.detected_auth_json)

  # Resolution order: explicit override > detected real auth dir >
  # local fallback (docker/auth-data/, the empty dir the plugin's own
  # first-run /connect flow would populate from scratch).
  resolved_auth_dir = (
    var.host_auth_dir != "" ? var.host_auth_dir :
    local.host_auth_available ? local.default_host_auth_dir :
    abspath("${path.module}/../auth-data")
  )
}

resource "docker_image" "ctx_squid" {
  name = var.image_tag
  build {
    context    = "${path.module}/../.."
    dockerfile = "docker/Dockerfile"
  }
  # Rebuild whenever the Dockerfile or harness contents actually change,
  # not just because `terraform apply` was run again. Without this,
  # Terraform has no way to know the build inputs changed, since the
  # image name/tag alone doesn't.
  triggers = {
    dockerfile_sha1   = filesha1("${path.module}/../Dockerfile")
    plugin_sha1       = filesha1("${path.module}/../../.opencode/plugins/ctx-squid.ts")
    store_sha1        = filesha1("${path.module}/../../.opencode/plugins/lib/store.ts")
    estimate_sha1     = filesha1("${path.module}/../../.opencode/plugins/lib/estimate.ts")
    compress_sha1     = filesha1("${path.module}/../../.opencode/plugins/lib/compress.ts")
    rtk_sha1          = filesha1("${path.module}/../../.opencode/plugins/lib/rtk.ts")
    rtk_filters_sha1  = filesha1("${path.module}/../../.opencode/plugins/lib/rtk-filters/filters.json")
    config_sha1       = filesha1("${path.module}/../../.opencode/ctx-squid.jsonc")
    select_model_sha1 = filesha1("${path.module}/../../scripts/select-model.ts")
    run_session_sha1  = filesha1("${path.module}/../../scripts/run-session.ts")
  }
}

resource "docker_container" "ctx_squid" {
  name  = var.container_name
  image = docker_image.ctx_squid.image_id

  # Kept running (not one-shot) so `docker exec -it` can attach for the
  # actual interactive TESTPLAN.md session — see README-TERRAFORM.md for
  # why this differs from docker-compose.yml's `run --rm -it` model.
  # opencode itself needs a real attached TTY to be useful interactively;
  # a container Terraform just launches and walks away from can't provide
  # that, so this overrides the entrypoint to idle instead of launching
  # opencode immediately.
  entrypoint = ["sleep", "infinity"]
  must_run   = true
  stdin_open = true
  tty        = true

  # Same two runtime mounts as docker-compose.yml — the harness itself is
  # baked into the image (see the build block above), captures/ and
  # auth-data/ are the only things that need to survive independently of
  # the container's lifecycle.
  volumes {
    host_path      = abspath("${path.module}/../../captures")
    container_path = "/workspace/captures"
  }
  volumes {
    host_path      = local.resolved_auth_dir
    container_path = "/root/.local/share/opencode"
    read_only      = var.host_auth_readonly
  }

  env = var.opencode_api_key != "" ? ["OPENCODE_API_KEY=${var.opencode_api_key}"] : []
}
