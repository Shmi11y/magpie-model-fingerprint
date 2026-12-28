import { bindings, defineConfig } from 'cf/config';
import * as entrypoint from './src/index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'shmi1y-feedback',
    compatibilityDate: '2026-12-17',
    entrypoint,
    env: {
      DB: bindings.d1({
        id: 'e670630b-4e7c-4656-b7db-c2fb393bb9f1',
        name: 'magpie-fp-feedback',
      }),
      EMAIL: bindings.sendEmail(),
      ADMIN_TOKEN: bindings.secret(),
      IP_SALT: bindings.secret(),
      ALERT_EMAIL_FROM: bindings.secret(),
      ALERT_EMAIL_TO: bindings.secret(),
    },
  },
});
