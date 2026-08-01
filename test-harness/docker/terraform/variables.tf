variable "image_tag" {
  description = "Tag for the built image. Matches the tag used in docker-compose.yml so both paths produce comparable artifacts."
  type        = string
  default     = "ctx-squid-test:latest"
}

variable "container_name" {
  description = "Name for the managed container."
  type        = string
  default     = "ctx-squid-test"
}

variable "opencode_api_key" {
  description = "OPENCODE_API_KEY, if not using /connect + the persisted auth-data volume. Leave empty to rely on auth-data/ instead."
  type        = string
  sensitive   = true
  default     = ""
}

variable "host_auth_dir" {
  description = "Override for the host's opencode auth directory. Leave empty to auto-detect (~/.local/share/opencode) and fall back to the local ./auth-data/ directory if nothing's found there."
  type        = string
  default     = ""
}

variable "host_auth_readonly" {
  description = "Mount the detected host auth directory read-only. Default false, since opencode may need to refresh tokens in place — set true for stricter isolation if you'd rather it never write back to your real credential store."
  type        = bool
  default     = false
}
