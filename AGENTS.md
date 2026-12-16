# macOS Runner

## Progress tracking

Use the local Gantodo project `macos`. Read `gantodo --json project show macos` and the relevant task before starting work. Reuse the task when the request refines an existing outcome.

Follow `gantodo skills report` for assigned work and `gantodo skills plan` for backlog planning. Record the current request, update the task at meaningful checkpoints, and finish the turn before the final response. Include checks, remaining work, and any blockers. Keep acceptance separate from implementation.

Use repository-relative paths and SHA-256 commit IDs in progress records. Omit optional absolute path fields. Keep local account names and hostnames out of reports and tracked files. Leave the Gantodo database in its configured local store.

## Temporary storage

The system temporary directory is RAM-backed. Keep large downloads, builds, test fixtures and VM images on disk. Use the runner's work directory or a private directory under ignored `dist` for experiments. Keep Unix socket paths short and clean up disposable work after testing.
