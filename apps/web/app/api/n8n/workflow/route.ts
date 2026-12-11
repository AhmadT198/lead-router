// The n8n edition's workflow, as the file to import (Workflows → Import from file).
import workflow from "../../../../../../n8n/lead-router.workflow.json" with { type: "json" };

export function GET() {
  return new Response(JSON.stringify(workflow, null, 2), {
    headers: { "content-type": "application/json", "content-disposition": 'attachment; filename="lead-router.workflow.json"' },
  });
}
