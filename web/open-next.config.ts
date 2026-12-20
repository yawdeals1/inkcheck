import { defineCloudflareConfig } from "@opennextjs/cloudflare";

// OpenNext shells out to the package's build command to produce the Next.js build. The package's own `build`
// script is OpenNext itself, so leaving the default would make the build spawn itself forever.
export default {
  ...defineCloudflareConfig(),
  buildCommand: "pnpm run build:next",
};
