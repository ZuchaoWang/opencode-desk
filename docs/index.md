# Documentation

OpenCode Desk is implemented against the pinned OpenCode 2.4.3. The project docs define the product and its behavior; the implementation docs describe the system as built.

## Product and design

1. [Mission](project/mission.md) — problem, audience, approach, scope.
2. [Concepts](project/concepts.md) — vocabulary used in the rest of the docs.
3. [Usage scenarios](project/usage_scenarios.md) — situations the product must handle.
4. [UI design](project/ui_design.md) — pages, routes, interaction.
5. [Status](project/status.md) — decisions, current stage, and open items.

## Implementation and deployment

- [Architecture](implementation/architecture.md) — responsibilities, runtime flows, and the verified OpenCode compatibility facts.
- [API](implementation/api.md) — the HTTP API and event stream between the browser and the backend.
- [Deployment](implementation/deploy.md) — container startup, mounts, permissions, and operations.
- [Tech stack](implementation/tech_stack.md) — tools and the versions the lockfile pins.

## Repository

- [AGENTS.md](../AGENTS.md) — instructions for coding agents, including the repo's commands.
- [templates/](../templates/README.md) — the configuration files an operator copies into place.
- `scripts/` — check, build, end-to-end, visual capture, and packaged-deployment scripts.
