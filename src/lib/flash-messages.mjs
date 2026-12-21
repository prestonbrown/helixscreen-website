// What the /flash/ page says about a connected K-Touch, from classify() and
// recommend() in ktouch-detect.mjs.

const channelName = (c) => c.charAt(0).toUpperCase() + c.slice(1);
const follows = (v) => (/^v?\d+\.\d+\.\d+-/.test(v) ? 'beta' : 'stable');

/** One or two sentences for @p panel with recommendation @p pick among @p channels. */
export function describePanel(panel, pick, channels) {
  const target = channels.find((c) => c.channel === pick.channel);
  const offer = target ? `${channelName(target.channel)} ${target.version}` : 'the build below';
  switch (panel.kind) {
    case 'empty':
      return `This panel's flash is empty. ${offer} is selected, with erase on for a clean first install.`;
    case 'other':
      return (
        `This panel runs other firmware (${panel.project}), most likely the K-Touch's stock firmware. ` +
        `Installing replaces it, so back the stock firmware up first if you may want it back (see the install guide). ` +
        `${offer} is selected, with erase on.`
      );
    case 'unfinished':
      return `A HelixScreen ${panel.version} install on this panel did not finish. Installing ${offer} finishes it and keeps the panel's settings.`;
    case 'helixscreen': {
      const runs = `This panel runs HelixScreen ${panel.version} (${follows(panel.version)}).`;
      if (pick.status === 'update') return `${runs} ${offer} is available and selected. The panel keeps its WiFi and settings.`;
      if (pick.status === 'current') return `${runs} That is the newest ${pick.channel} build. You can reinstall it or pick another version.`;
      return `${runs} That is newer than any build offered here. Installing one replaces it.`;
    }
    default:
      return '';
  }
}
