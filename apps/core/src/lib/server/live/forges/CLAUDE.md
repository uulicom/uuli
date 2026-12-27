# Forges

- index.ts selects a verified review service. github.ts uses the existing GitHub transport. gitlab.ts and azure-devops.ts translate CLI results into the same exact-revision review model.
- types.ts defines the boundary. Check and comment text is untrusted and stays outside the watch record.
