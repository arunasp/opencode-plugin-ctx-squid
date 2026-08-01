output "resolved_auth_dir" {
  description = "Which auth directory actually got mounted — your real host opencode auth store, or the local fallback. Check this before assuming which credentials the container has access to."
  value       = local.resolved_auth_dir
}

output "container_name" {
  description = "Name of the running container. Use with `docker exec -it <name> opencode` to start the actual interactive session."
  value       = docker_container.ctx_squid.name
}

output "image_id" {
  description = "Built image ID — same artifact docker-compose.yml's `docker compose build` would produce, just built via `terraform apply` instead."
  value       = docker_image.ctx_squid.image_id
}

output "next_step" {
  description = "Exact command to start the interactive opencode session inside the container Terraform just created."
  value       = "docker exec -it ${docker_container.ctx_squid.name} opencode"
}
