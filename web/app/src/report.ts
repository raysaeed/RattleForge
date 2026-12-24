// Copyright 2026 RattleForge contributors
// SPDX-License-Identifier: Apache-2.0

/** The address of a new issue on GitHub that is filled in already. The reader sees all of it before they send it. It
 *  never has their code, the name of a program or its input, and nothing about their device but these two names.
 *  (https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/creating-an-issue) */
export function reportAddress(issues: string, version: string, agent: string, touches = 0, build = ''): string {
  const address = new URL(issues);
  address.searchParams.set('body', `**What happened?**



**How can we see it again?**



<!-- To show the code, you can add a share link. -->

RattleForge ${version} (beta)${build && `, build ${build}`}
Browser: ${browserOf(agent)}
System: ${systemOf(agent, touches)}
`);
  return address.href;
}

// Most browsers also say the names of others, so the first one that fits counts.
const BROWSERS: [RegExp, string][] = [
  [/\bEdg(?:A|iOS)?\/(\d+)/, 'Edge'],
  [/\bOPR\/(\d+)/, 'Opera'],
  [/\bSamsungBrowser\/(\d+)/, 'Samsung Internet'],
  [/\b(?:Firefox|FxiOS)\/(\d+)/, 'Firefox'],
  [/\b(?:Chrome|CriOS)\/(\d+)/, 'Chrome'],
  [/\bVersion\/(\d+(?:\.\d+)?).* Safari\//, 'Safari'],
];
export function browserOf(agent: string): string {
  for (const [said, name] of BROWSERS) {
    const version = agent.match(said)?.[1];
    if (version) return `${name} ${version}`;
  }
  return '';
}

/** Without a version: browsers no longer say the true one there. */
export function systemOf(agent: string, touches = 0): string {
  if (/iPhone|iPod/.test(agent)) return 'iOS';
  // (an iPad says that it's a Mac, and no Mac has a touch screen)
  if (/iPad/.test(agent) || (/Macintosh/.test(agent) && touches > 1)) return 'iPadOS';
  return (['Android', 'Windows', 'CrOS', 'Macintosh', 'Linux'].find((one) => agent.includes(one)) ?? '').replace('CrOS', 'ChromeOS').replace('Macintosh', 'macOS');
}
