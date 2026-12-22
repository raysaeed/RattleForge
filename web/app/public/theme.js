// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
// Runs before the first paint, so a chosen look never flashes the other one. Dark is how the page comes.
{
  let theme = null;
  try { theme = localStorage.getItem('rattleforge.look'); } catch { /* it stays dark */ }
  if (theme !== 'system') document.documentElement.dataset.theme = theme === 'light' ? 'light' : 'dark';
}
