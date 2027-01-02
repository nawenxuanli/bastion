// Error pages: what failed, in plain words, and what to try. A bad certificate has no "open anyway": Bastion never opens it.
function errorText(code, desc, url, tor) {
  const host = (() => { try { return new URL(url).hostname; } catch { return ''; } })() || url;
  const say = (title, text, hint = '', game = false) => ({ title, text, hint, game, code: desc || `Error ${code}` });
  if (code <= -200 && code > -300) return say("This connection isn't private", `${host}'s security certificate can't be trusted, so someone could be pretending to be this site. Bastion didn't open it.`, "If your Mac's date and time are wrong, fix them and try again.");
  if (tor && (code === -130 || code === -102)) return say("Can't reach the Tor network", 'Tor may still be connecting.', 'Wait a moment, then try again.');
  if (code === -105 || code === -137) return say("Can't find this site", `Bastion couldn't find ${host}.`, 'Check the address for typos.');
  if (code === -106) return say("You're offline", "Your Mac isn't connected to the internet.", 'Check your Wi-Fi or network, then try again.', true);
  if (code === -20) return say('Guard blocked this page', `${host} is on one of Guard's block lists.`, 'To open it anyway, turn Guard off for this site in the Guard panel, then try again.');
  if ([-7, -21, -100, -101, -102, -109, -118, -324].includes(code)) return say(`${host} isn't answering`, 'The site may be down, or your network may be blocking it.', 'Try again in a moment.');
  return say("This page couldn't load", `Bastion couldn't open ${host}.`);
}
// Runs inside the error page (stringified), so it uses nothing from main.js.
function renderError(e) {
  const el = (tag, text, attrs = {}) => Object.assign(document.createElement(tag), { textContent: text }, attrs);
  const style = el('style', `
    :root { color-scheme: light dark; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #1a1b1e; color: #e8e8ec;
      font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; }
    main { max-width: 520px; padding: 32px; }
    canvas { display: block; width: 100%; aspect-ratio: 16 / 5; margin: 0 0 24px; border-radius: 12px; touch-action: none; }
    canvas:focus { outline: none; }
    canvas:focus-visible { outline: 2px solid #8a8b93; outline-offset: 3px; }
    main:has(canvas) { width: min(640px, 100vw); max-width: none; box-sizing: content-box; padding: 24px 0; }
    h1 { margin: 0 0 12px; font-size: 24px; font-weight: 600; }
    p { margin: 0 0 8px; color: #b8b9c0; }
    code { display: block; margin: 16px 0 24px; color: #8a8b93; font-size: 12px; }
    button { height: 34px; padding: 0 16px; border: 0; border-radius: 8px; background: #fb6a2c; color: #1c0e06; font: inherit; font-weight: 500; }
    button:hover { filter: brightness(1.1); }
    @media (prefers-color-scheme: light) { body { background: #f7f7f8; color: #1c1d20; } p { color: #4a4b52; } code { color: #6d6e76; } button { background: #ad3f0c; color: #fff; } }`);
  const main = el('main', '');
  // Offline: a game to pass the time (offline-game.js draws it).
  if (e.game) { const game = el('canvas', '', { tabIndex: 0 }); game.setAttribute('role', 'img'); game.setAttribute('aria-label', 'Rampart Run, a game: Space jumps, the down arrow ducks.'); main.append(game); }
  main.append(el('h1', e.title), el('p', e.text), ...(e.hint ? [el('p', e.hint)] : []), el('code', e.code), el('button', 'Try Again', { onclick: () => location.reload() }));
  document.head.replaceChildren(style);
  document.title = e.title; // after the head is replaced, which holds the <title>
  document.body.replaceChildren(main);
  if (!e.game) document.querySelector('button').focus(); // the game takes the keyboard: Space jumps
}

module.exports = { errorText, renderError };
