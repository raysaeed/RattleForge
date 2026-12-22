// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0
// Runs before the first paint, so a chosen look never flashes the other one.
try {
  const theme = localStorage.getItem('rattleforge.theme');
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
} catch {}
