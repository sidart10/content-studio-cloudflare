// content-studio-share: the public half of src/share.ts. Deployed separately (npm run deploy:share,
// wrangler.share.jsonc) on its own workers.dev hostname, which Cloudflare Access does not cover. It serves only
// /v/<token>.<ext> for a live share record and holds no other route, binding or secret.
import { serveShare } from "./share";

export default {
  fetch(request, env) {
    return serveShare(request, env);
  },
} satisfies ExportedHandler<Env>;
