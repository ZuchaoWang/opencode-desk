# Documentation

How the documentation is organized, and what to read first.

OpenCode Desk is in design and planning. These documents define what the product is, how it is meant to behave, and the system it will be built on. They do not yet describe code.

## Reading order

1. [Mission](project/mission.md) — problem, audience, approach, scope.
2. [Concepts](project/concepts.md) — vocabulary used in the rest of the docs.
3. [Usage scenarios](project/usage_scenarios.md) — situations the product must handle.
4. [UI design](project/ui_design.md) — pages, routes, interaction.
5. [Architecture](implementation/architecture.md) — components, state ownership, flows.
6. [Deployment](implementation/deploy.md) — container, storage, configuration, operations.
7. [Tech stack](implementation/tech_stack.md) — languages, frameworks, toolchain.

[Status](project/status.md) tracks stage, decisions, and next steps; start there when resuming work.

## project/

- [mission.md](project/mission.md) — what the project is for, who it serves, what is in and out of scope.
- [status.md](project/status.md) — current stage, dated decisions, what is still to validate, next tasks.
- [usage_scenarios.md](project/usage_scenarios.md) — concrete situations with goal, action, and observable result.
- [concepts.md](project/concepts.md) — active vocabulary and where each term appears.
- [ui_design.md](project/ui_design.md) — page hierarchy with routes, per-page goals, and user interaction.

## implementation/

- [architecture.md](implementation/architecture.md) — system components, who owns which state, runtime flows, key decisions, compatibility scope.
- [tech_stack.md](implementation/tech_stack.md) — languages, frameworks, and where versions are pinned.
- [deploy.md](implementation/deploy.md) — Docker Compose deployment, persistent storage, server-side configuration, backup and upgrade.

## Not yet written

- An API contract for the application backend, once the integration surface is validated.
- An administrator guide and a user guide, drawn from the deployment spec and the UI design.
- Module designs, only where a module's design is too large for the architecture doc.
