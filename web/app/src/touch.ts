// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

/** Whether this is used by touch, and likely without a keyboard. Some phones say that they can hover, so a finger counts too. */
export const byTouch = () => matchMedia('(hover: none), (pointer: coarse)').matches;
