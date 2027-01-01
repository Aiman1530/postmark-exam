export function buildOpenApiSpec(serverUrl = "http://127.0.0.1:8080") {
  return {
    openapi: "3.1.0",
    info: {
      title: "The Office of Tomorrow (Postmark) API",
      version: "2.0.0",
      description:
        "Versioned API for charter analysis, multi-role hearing transactions, CRDT annotations, resumable permit synthesis jobs, and async press bulletins.",
    },
    servers: [{ url: serverUrl }, { url: "http://127.0.0.1:3000" }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
        },
      },
      schemas: {
        ErrorResponse: {
          type: "object",
          properties: {
            statusCode: { type: "integer" },
            error: { type: "string" },
            message: { type: "string" },
            requestId: { type: "string" },
            instanceId: { type: "string" },
            traceId: { type: "string" },
            path: { type: "string" },
            timestamp: { type: "string" },
          },
        },
        LoginRequest: {
          type: "object",
          additionalProperties: false,
          required: ["name", "password"],
          properties: {
            name: { type: "string", enum: ["clerk", "inspector", "judge"] },
            password: { type: "string", minLength: 8, maxLength: 120 },
          },
        },
        LoginResponse: {
          type: "object",
          properties: {
            role: { type: "string" },
            sid: { type: "string" },
            token: { type: "string" },
            refreshToken: { type: "string" },
            expiresIn: { type: "integer" },
          },
        },
        RefreshRequest: {
          type: "object",
          additionalProperties: false,
          required: ["refreshToken"],
          properties: {
            refreshToken: { type: "string" },
          },
        },
        CommandRequest: {
          type: "object",
          additionalProperties: false,
          required: ["key", "version", "action"],
          properties: {
            key: { type: "string", pattern: "^[A-Za-z0-9_-]{1,80}$" },
            version: { type: "integer", minimum: 0 },
            action: {
              type: "string",
              enum: ["open", "deliver", "seal", "publish"],
            },
            start: { type: "integer", minimum: 0 },
            letter: { type: "string" },
          },
        },
        NoteRequest: {
          type: "object",
          additionalProperties: false,
          required: ["tag", "version", "text", "op", "seen"],
          properties: {
            tag: { type: "string", pattern: "^[a-zA-Z0-9_-]{1,64}$" },
            version: { type: "integer", minimum: 0 },
            text: { type: "string", minLength: 1, maxLength: 90 },
            op: { type: "string", enum: ["add", "remove"] },
            seen: { type: "array", items: { type: "string" }, maxItems: 256 },
          },
        },
        CheckRequest: {
          type: "object",
          required: ["bits"],
          properties: {
            bits: { type: "string" },
            permits: { type: "array", items: { type: "string" } },
          },
        },
      },
    },
    paths: {
      "/health": {
        get: {
          summary: "Health probe",
          responses: { "200": { description: "Healthy" } },
        },
      },
      "/login": {
        post: {
          summary: "Authenticate desk role",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/LoginRequest" },
              },
            },
          },
          responses: {
            "201": {
              description: "Access and rotating refresh tokens",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/LoginResponse" },
                },
              },
            },
            "400": { description: "Validation failure" },
            "401": { description: "Invalid credentials" },
          },
        },
      },
      "/refresh": {
        post: {
          summary: "Rotate refresh token and issue new access token",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/RefreshRequest" },
              },
            },
          },
          responses: {
            "201": { description: "Rotated token pair" },
            "401": { description: "Invalid, expired, or reused token" },
          },
        },
      },
      "/logout": {
        post: {
          summary: "Revoke current session across replicas",
          security: [{ bearerAuth: [] }],
          responses: {
            "201": { description: "Session revoked" },
            "401": { description: "Unauthorized" },
          },
        },
      },
      "/api/charter": {
        get: {
          summary: "Get active charter definition",
          security: [{ bearerAuth: [] }],
          responses: { "200": { description: "Active charter JSON" } },
        },
      },
      "/api/openapi.json": {
        get: {
          summary: "Download OpenAPI 3.1 specification",
          responses: { "200": { description: "OpenAPI document" } },
        },
      },
      "/api/hearing/{id}": {
        get: {
          summary: "Read current or historical hearing state",
          security: [{ bearerAuth: [] }],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "at", in: "query", required: false, schema: { type: "integer" } },
          ],
          responses: { "200": { description: "Hearing view" } },
        },
        post: {
          summary: "Submit atomic, idempotent hearing decision",
          security: [{ bearerAuth: [] }],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/CommandRequest" },
              },
            },
          },
          responses: {
            "201": { description: "Accepted decision receipt" },
            "400": { description: "Invalid command" },
            "403": { description: "Role separation violation" },
            "409": { description: "Version or idempotency key conflict" },
          },
        },
      },
      "/api/hearing/{id}/events": {
        get: {
          summary: "Read ordered hearing decision journal",
          security: [{ bearerAuth: [] }],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
          ],
          responses: { "200": { description: "Journal array" } },
        },
      },
      "/api/hearing/{id}/replay": {
        get: {
          summary: "Verify full replay from opening charter + journal",
          security: [{ bearerAuth: [] }],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "at", in: "query", required: false, schema: { type: "integer" } },
          ],
          responses: { "200": { description: "Replay report" } },
        },
      },
      "/api/hearing/{id}/ruling": {
        get: {
          summary: "Generate <=150-word formal tribunal ruling",
          security: [{ bearerAuth: [] }],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "at", in: "query", required: false, schema: { type: "integer" } },
          ],
          responses: { "200": { description: "Formal ruling text and metadata" } },
        },
      },
      "/api/hearing/{id}/feed": {
        get: {
          summary: "Server-Sent Events live hearing decision stream",
          security: [{ bearerAuth: [] }],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "after", in: "query", required: false, schema: { type: "integer" } },
          ],
          responses: { "200": { description: "text/event-stream" } },
        },
      },
      "/api/hearing/{id}/notes": {
        get: {
          summary: "List OR-Set annotation ops and resolved visible notes",
          security: [{ bearerAuth: [] }],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
          ],
          responses: { "200": { description: "Rows + resolved visible OR-Set" } },
        },
        post: {
          summary: "Submit idempotent OR-Set annotation operation",
          security: [{ bearerAuth: [] }],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/NoteRequest" },
              },
            },
          },
          responses: { "201": { description: "Updated annotation state" } },
        },
      },
      "/api/hearing/{id}/analysis": {
        get: {
          summary: "Compute full dependency graph, proofs, and state graphs",
          security: [{ bearerAuth: [] }],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "permits", in: "query", required: false, schema: { type: "string" } },
          ],
          responses: { "200": { description: "AnalysisResult JSON" } },
        },
      },
      "/api/hearing/{id}/check": {
        post: {
          summary: "Evaluate a register bit-word with firing/blocking rules and proofs",
          security: [{ bearerAuth: [] }],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/CheckRequest" },
              },
            },
          },
          responses: { "200": { description: "EvalResult JSON" } },
        },
      },
      "/api/hearing/{id}/plan": {
        get: {
          summary: "Run Mayor's Sealed Pouch resilient permit search",
          security: [{ bearerAuth: [] }],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
          ],
          responses: { "200": { description: "PlanSearchResult JSON" } },
        },
      },
      "/api/hearing/{id}/jobs": {
        get: {
          summary: "List resumable permit analysis jobs",
          security: [{ bearerAuth: [] }],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
          ],
          responses: { "200": { description: "Array of analysis jobs" } },
        },
        post: {
          summary: "Create a leased, fenced permit analysis job",
          security: [{ bearerAuth: [] }],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
          ],
          responses: { "201": { description: "Created analysis job" } },
        },
      },
      "/api/hearing/{id}/jobs/{jobId}": {
        get: {
          summary: "Get permit analysis job progress",
          security: [{ bearerAuth: [] }],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "jobId", in: "path", required: true, schema: { type: "string" } },
          ],
          responses: { "200": { description: "Job state" } },
        },
      },
      "/api/hearing/{id}/jobs/{jobId}/cancel": {
        post: {
          summary: "Cancel a running or queued permit analysis job",
          security: [{ bearerAuth: [] }],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "jobId", in: "path", required: true, schema: { type: "string" } },
          ],
          responses: { "201": { description: "Cancelled job" } },
        },
      },
      "/api/hearing/{id}/bulletins": {
        get: {
          summary: "List durable press bulletins and coverage summary",
          security: [{ bearerAuth: [] }],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
          ],
          responses: { "200": { description: "Bulletins list" } },
        },
      },
      "/api/hearing/{id}/bulletins/coverage": {
        get: {
          summary: "Get longest contiguous published prefix, highest version, and oldest gap",
          security: [{ bearerAuth: [] }],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
          ],
          responses: { "200": { description: "Coverage report" } },
        },
      },
    },
  };
}
