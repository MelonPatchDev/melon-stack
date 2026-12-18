// melon finding: how an agent files what it found outside its lane. The issue starts `parked`, so
// nothing starts it until an orchestrator triages it (launch and gate refuse it until then).
import { readFileSync } from 'node:fs';
import { gh } from '../lib/sh.mjs';

export const help = `melon finding "<title>" --area <a> [--body <text> | --body-file <f>] [--caused-by <pr>]
  Files an agent's finding as an issue labelled parked, found-by-agent and area:<a> (one of the
  config's "areas" when it sets any). The body is --body or the file's text, then
  "Caused by: #<pr>" when given, and ends with [found by agent]. Prints the issue URL.
  A parked issue is not started (melon launch and melon gate refuse it) until it's triaged.
  Exit 0: filed. 1: gh failed (nothing filed). 2: usage, or an unreadable --body-file.`;

/**
 * The line launch and gate print for a parked issue: the triage rule, then the command that ends
 * triage. One place, so the two refusals can't drift apart.
 */
export const triageLine = (n) =>
  `#${n} is parked: triage it first. Start it only if it's MVP-path work or a bug on a live user path, or the owner asked; then: gh issue edit ${n} --remove-label parked`;

/** The issue body: the text, then the Caused by line when given, then the agent mark. */
export function findingBody(text, causedBy) {
  return [String(text ?? '').trim(), causedBy ? `Caused by: #${causedBy}` : '', '[found by agent]'].filter(Boolean).join('\n\n');
}

function usage(problem) {
  console.log(`${problem}\n\n${help}`);
  return 2;
}

export function main(args, config) {
  const { flags, positional } = args;
  const title = positional[0];
  if (positional.length !== 1 || typeof title !== 'string' || !title.trim()) return usage('Give the title as one quoted argument.');
  if (typeof flags.area !== 'string') return usage('--area <a> is required.');
  if (config.areas.length && !config.areas.includes(flags.area)) return usage(`Unknown area "${flags.area}": the config's areas are ${config.areas.join(', ')}.`);
  if (flags.body !== undefined && flags['body-file'] !== undefined) return usage('Give --body or --body-file, not both.');
  for (const name of ['body', 'body-file', 'caused-by']) {
    if (flags[name] === true) return usage(`--${name} needs a value.`);
  }
  const causedBy = flags['caused-by']?.replace(/^#/, '');
  if (causedBy !== undefined && !/^\d+$/.test(causedBy)) return usage(`--caused-by takes a PR number, not "${flags['caused-by']}".`);
  let text = flags.body;
  if (flags['body-file'] !== undefined) {
    try {
      text = readFileSync(flags['body-file'], 'utf8');
    } catch (err) {
      return usage(`Can't read --body-file: ${err.message}`);
    }
  }
  const url = gh(['issue', 'create', '--title', title.trim(), '--label', `parked,found-by-agent,area:${flags.area}`, '--body', findingBody(text, causedBy)]);
  console.log(url);
  return 0;
}
