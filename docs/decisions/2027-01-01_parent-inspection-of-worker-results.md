Decision (2027-01-01, owner): The parent can inspect its team's work directly while the team runs and revisit retained results under current access. A worker should not need another turn to hand over evidence it already produced.

The parent requests evidence by run and worker. Keep large outputs on demand. Recheck the run, child, permissions and attempt before returning results. Separate live files from recorded commits. Keep worker writes, private reasoning, credentials and approval decisions out of this capability.

The parent can inspect a worker preview during its active session and stage worker images directly in a reply. Staging, saving and display are separate. A saved image in a parent reply confirms persistence only.

Code in `apps/core/src/lib/server/workflows/{tools,evidence,team-context}.ts`.

The chat reports each team image after decoding and layout. This confirms rendering only, never that a person saw or approved it. Retry transient image and receipt failures independently with a bounded delay. Hold requests for visual approval while a requested image is missing, pending or failed. Keep unrelated decisions available.
