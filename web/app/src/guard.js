// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
//
// Runs if the app doesn't: when one of the files that the page starts with is missing or broken. That happens in the few
// seconds in which a new version reaches some of the host's servers and not yet others
// (https://developers.cloudflare.com/workers/versions-and-deployments/version-skew/), or when the connection drops.
// The page then reloads by itself, once, and after that it shows a message with a button.
//
// vite.config.ts puts this inside index.html, so it is there whenever the page is. It uses only what old browsers know,
// and none of the page's style, which may be what is missing. It stores nothing on the device: the browser itself knows
// that a page was reloaded, and the mark on the tab's own history entry is for one that doesn't say so.
(function () {
  'use strict';
  var box = null, title, words, button;
  var SAVED = ' Programs you saved are still here.';
  var MISSING = ['The app didn’t load', 'Some of its files didn’t arrive. If reloading doesn’t help, wait a minute or update your browser.' + SAVED];
  var OFFLINE = ['You’re offline', 'The app needs the internet to load. Connect, then press Reload.' + SAVED];

  /** src/main.ts sets this as it starts. */
  function runs() { return !!(document.body && document.body.getAttribute('data-state')); }

  function reloaded() {
    try {
      var visit = performance.getEntriesByType('navigation')[0];
      return !visit || visit.type === 'reload' || !!(history.state && history.state.again);
    } catch (error) { return true; }
  }

  function make(kind, style, parent) {
    var it = document.createElement(kind);
    it.style.cssText = style;
    parent.appendChild(it);
    return it;
  }
  /** Covers the page, whose buttons do nothing, so nothing can be typed that a reload would lose. */
  function say(text, canReload) {
    if (!box) {
      box = make('div', 'position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(10,6,22,.82);color-scheme:dark;font:16px/1.5 Inter,system-ui,sans-serif', document.documentElement);
      box.id = 'no-start';
      var card = make('div', 'box-sizing:border-box;width:100%;max-width:400px;padding:24px;border:1px solid #453a63;border-radius:24px;background:#201936;color:#f4f0ff;text-align:center', box);
      card.setAttribute('role', 'alert');
      title = make('p', 'margin:0 0 8px;font-size:22px;font-weight:700;line-height:1.25', card);
      words = make('p', 'margin:0;color:#c9c0e0', card);
      button = make('button', 'min-height:48px;margin:20px 0 0;padding:0 32px;border:0;border-radius:24px;background:linear-gradient(90deg,#d42a83,#7c4dea);color:#fff;font:inherit;font-weight:700;cursor:pointer', card);
      button.type = 'button';
      button.textContent = 'Reload';
      button.onclick = function () {
        button.disabled = true;
        site().then(function (there) {
          if (there || navigator.onLine !== false) return again(there);
          button.disabled = false;
          say(OFFLINE, true);
        });
      };
      cover();
      document.addEventListener('DOMContentLoaded', cover);
    }
    title.textContent = text[0];
    words.textContent = text[1];
    button.style.display = canReload ? '' : 'none';
    if (canReload) button.focus();
  }
  function cover() { if (document.body) document.body.setAttribute('inert', ''); }

  /** Whether the site answers, and not the sign-in page of a public network. (sw.js never answers for itself.) */
  function site() {
    return new Promise(function (done) {
      setTimeout(done, 8000, false);
      fetch('./sw.js', { cache: 'no-store' }).then(function (it) { return it.text(); })
        .then(function (text) { done(/^const BUILD = /m.test(text)); }, function () { done(false); });
    });
  }

  /** If sw.js gave this page, what it keeps is what doesn't start. So all comes from the site, and is kept anew. */
  function again(there) {
    var kept = there && navigator.serviceWorker && navigator.serviceWorker.controller
      ? navigator.serviceWorker.getRegistration('./').then(function (it) { return it && it.unregister(); }) : Promise.resolve();
    kept.catch(function () {}).then(function () {
      try { history.replaceState({ again: true }, ''); } catch (error) { /* the browser's own word has to do */ }
      location.reload();
    });
  }

  function fail() {
    if (box) return;
    if (navigator.onLine === false) return say(OFFLINE, true);
    if (runs() || reloaded()) return say(MISSING, true);
    say(['One moment', 'Loading the app again.'], false);
    // The other servers need a moment too.
    setTimeout(function () {
      site().then(function (there) {
        if (there) again(true);
        else say(navigator.onLine === false ? OFFLINE : MISSING, true);
      });
    }, 1500);
  }

  addEventListener('error', function (event) {
    var from = event.target;
    if (from && (from.tagName === 'SCRIPT' || (from.tagName === 'LINK' && from.rel === 'stylesheet'))) fail();
  }, true);
  // (a script that came, but is cut short or is another version's)
  addEventListener('load', function () { if (!runs()) fail(); });
})();
