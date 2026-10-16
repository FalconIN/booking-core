// PM2 apps for ONE venue on its own host user. Everything comes from the
// environment (set by the shell that runs `pm2 startOrReload`, see
// scripts/deploy.sh); nothing venue-specific is hard-coded here.
//   VENUE_SLUG   required
//   DEPLOY_ROOT  default /srv/<slug>
const slug = process.env.VENUE_SLUG;
if (!slug) throw new Error('VENUE_SLUG is required');
const root = process.env.DEPLOY_ROOT || `/srv/${slug}`;

const common = {
  cwd: `${root}/current`,
  node_args: [`--env-file=${root}/shared/.env`],
  max_restarts: 10,
  restart_delay: 2000,
  time: true,
};

module.exports = {
  apps: [
    { ...common, name: `${slug}-web`, script: 'core/server.js', instances: 1, exec_mode: 'fork', env: { NODE_ENV: 'production' } },
    { ...common, name: `${slug}-worker`, script: 'core/worker.js', instances: 1, exec_mode: 'fork', env: { NODE_ENV: 'production' } },
  ],
};
