// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
// Runs before the first paint, so a chosen look never flashes the other one. Dark is how the page comes.
{
  let theme = null;
  try { theme = localStorage.getItem('rattleforge.look'); } catch { /* it stays dark */ }
  if (theme !== 'system') document.documentElement.dataset.theme = theme === 'light' ? 'light' : 'dark';

  // The bar of an installed window takes the page's own color.
  const bar = document.head.appendChild(Object.assign(document.createElement('meta'), { name: 'theme-color' }));
  const light = matchMedia('(prefers-color-scheme: light)');
  const paint = () => { bar.content = (document.documentElement.dataset.theme ?? (light.matches ? 'light' : 'dark')) === 'light' ? '#f7f4ff' : '#120d24'; };
  new MutationObserver(paint).observe(document.documentElement, { attributeFilter: ['data-theme'] });
  light.addEventListener('change', paint);
  paint();
}
