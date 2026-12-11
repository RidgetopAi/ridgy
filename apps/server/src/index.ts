import { buildApp } from './app.js';

async function main() {
  const ctx = await buildApp({ logger: true });

  const shutdown = async () => {
    await ctx.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await ctx.app.listen({ port: ctx.config.port, host: ctx.config.host });
  console.log(
    `Ridgy server listening on http://${ctx.config.host}:${ctx.config.port} (Hydrogen=${ctx.config.geminiModelHydrogen}, Neon=${ctx.config.geminiModelNeon})`
  );
}

main().catch((err) => {
  console.error('Failed to start Ridgy server:', err);
  process.exit(1);
});
