// Dímelo workflow service. Importing a task file registers its tasks with the SDK.
// The SDK's task server starts on its own when Render (or `render workflows dev`)
// sets RENDER_SDK_SOCKET_PATH, so there is no explicit start call here.
import "./tasks.js";
