// Dímelo workflow service. Importing a task file registers its tasks with the SDK.
// The SDK's task server starts on its own when Render (or `render workflows dev`)
// sets RENDER_SDK_SOCKET_PATH, so there is no explicit start call here.
import "./tasks.js";

// One line at startup, no secrets: which AI provider this service will use. On
// Render it's the first thing to check when grading or lessons look fake.
console.log(`dimelo-workflows: AI_PROVIDER=${process.env.AI_PROVIDER?.trim() || "fake (unset)"}, GEMINI_API_KEY ${process.env.GEMINI_API_KEY?.trim() ? "set" : "not set"}`);
