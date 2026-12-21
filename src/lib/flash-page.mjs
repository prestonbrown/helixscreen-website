// Drives the /flash/ page: connect, read the panel, preselect, install.
import { serialSupported, connect, readPanel, install, resetIntoApp, close } from './ktouch-flasher.mjs';
import { recommend } from './ktouch-detect.mjs';
import { compareTags } from './release-tags.mjs';
import { describePanel } from './flash-messages.mjs';

const root = document.getElementById('flash-root');
if (root) {
  const $ = (id) => document.getElementById(id);
  const channels = JSON.parse(root.dataset.channels);
  const connectBtn = $('flash-connect');
  const installBtn = $('flash-install');
  const erase = $('flash-erase');
  const found = $('flash-found');
  const result = $('flash-result');
  const logEl = $('flash-log');
  const radios = [...document.querySelectorAll('input[name="flash-channel"]')];
  const log = (line) => {
    logEl.textContent += `${new Date().toISOString().slice(11, 23)} ${line}\n`;
  };
  const why = (e) => String(e?.message ?? e).replace(/\.$/, '');
  const selected = () => radios.find((r) => r.checked) ?? radios[0];
  const show = (el, text) => {
    el.hidden = !text;
    el.textContent = text ?? '';
  };
  for (const r of radios) {
    r.addEventListener('change', () => {
      $('flash-version').textContent = selected().dataset.version;
    });
  }

  // The port the person granted. The page holds no open connection between the
  // read and the install, so the panel runs its firmware in between.
  let port = null;
  if (!window.isSecureContext) {
    $('flash-insecure').hidden = false;
    connectBtn.disabled = true;
  } else if (!serialSupported()) {
    $('flash-unsupported').hidden = false;
    connectBtn.disabled = true;
  }

  connectBtn.addEventListener('click', async () => {
    connectBtn.disabled = true;
    installBtn.disabled = true;
    show(result, null);
    let session = null;
    try {
      show(found, 'Connecting…');
      session = await connect(log);
      port = session.port;
      show(found, 'Reading what the panel runs…');
      const panel = await readPanel(session);
      log(`panel: ${JSON.stringify(panel)}`);
      await resetIntoApp(session);
      await close(session);
      session = null;
      const pick = recommend(panel, channels, compareTags);
      const radio = radios.find((r) => r.value === pick.channel);
      if (radio) {
        radio.checked = true;
        radio.dispatchEvent(new Event('change'));
      }
      erase.checked = pick.erase;
      show(found, describePanel(panel, pick, channels));
      installBtn.disabled = false;
      connectBtn.textContent = 'Connect again';
    } catch (e) {
      log(`connect failed: ${e?.message ?? e}`);
      show(found, null);
      if (e?.name !== 'NotFoundError') {
        show(result, `Couldn't talk to the panel: ${why(e)}. Unplug it, plug it back in and press Connect again.`);
      }
      if (session) {
        await resetIntoApp(session).catch(() => {});
        await close(session);
      }
    } finally {
      connectBtn.disabled = false;
    }
  });

  installBtn.addEventListener('click', async () => {
    if (!port) return;
    const radio = selected();
    installBtn.disabled = true;
    connectBtn.disabled = true;
    show(result, null);
    $('flash-progress').hidden = false;
    const bar = $('flash-bar');
    const text = $('flash-progress-text');
    let session = null;
    try {
      text.textContent = 'Connecting…';
      session = await connect(log, port);
      text.textContent = erase.checked ? 'Erasing the panel…' : 'Downloading…';
      await install(session, radio.dataset.manifest, erase.checked, (done, total) => {
        bar.value = done / total;
        text.textContent = `Writing ${Math.round((done / total) * 100)}%`;
      });
      bar.value = 1;
      text.textContent = 'Written and verified.';
      show(result, `HelixScreen ${radio.dataset.version} is installed. The panel restarts on its own.`);
      log(`installed ${radio.dataset.version} (erase ${erase.checked})`);
    } catch (e) {
      log(`install failed: ${e?.message ?? e}`);
      show(result, `The install stopped: ${why(e)}. Press Connect again and reinstall: an interrupted install can always be redone over USB.`);
    } finally {
      if (session) await close(session);
      port = null;
      connectBtn.disabled = false;
      connectBtn.textContent = 'Connect to the K-Touch';
    }
  });
}
