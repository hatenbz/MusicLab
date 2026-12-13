/**
 * amdlConfig.js — builds a per-destination amdl working directory.
 *
 * amdl resolves its configuration with a plain relative read:
 *   internal/app/config.go: os.ReadFile("config.yaml")
 * and exposes no --dest/--output flag, so the ONLY way to steer where an
 * individual job writes is to run amdl from a working directory whose
 * config.yaml carries the desired `*-save-folder` values.
 *
 * We therefore copy the real config (preserving credentials and every other
 * setting) and rewrite ONLY the save-folder keys.
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync, renameSync } from 'fs';
import { dirname, join } from 'path';
import { createHash } from 'crypto';

/** Save-folder keys amdl honours for audio output. */
const AUDIO_SAVE_KEYS = ['alac', 'atmos', 'aac'];

/**
 * Rewrite only the `*-save-folder` keys, preserving indentation, any trailing
 * comment, and every other line (including credentials) byte-for-byte.
 * @param {string} baseConfigText
 * @param {string} destPath absolute destination path
 * @returns {string}
 */
export function applyDestination(baseConfigText, destPath) {
  if (typeof destPath !== 'string' || !destPath.startsWith('/')) {
    throw new Error(`Destination path must be absolute, got: ${JSON.stringify(destPath)}`);
  }

  const seenLegacy = new Set();
  const seenPaths = new Set();
  let hasPathsSection = false;
  let inPathsSection = false;
  let pathsIndent = null;

  const lines = baseConfigText.split('\n').map((line) => {
    const pathsHeader = line.match(/^(\s*)paths:\s*(?:#.*)?$/);
    if (pathsHeader) {
      hasPathsSection = true;
      inPathsSection = true;
      pathsIndent = pathsHeader[1].length;
      return line;
    }

    if (inPathsSection) {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith('#')) {
        const leadingSpaces = line.match(/^(\s*)/)[1].length;
        if (leadingSpaces <= pathsIndent) {
          inPathsSection = false;
        } else {
          const nestedMatch = line.match(/^(\s*)(alac|atmos|aac):(.*)$/);
          if (nestedMatch) {
            const [, indent, key, rest] = nestedMatch;
            seenPaths.add(key);
            const hashIndex = rest.indexOf('#');
            const comment = hashIndex >= 0 ? rest.slice(hashIndex) : '';
            return `${indent}${key}: ${JSON.stringify(destPath)}${comment ? '   ' + comment : ''}`;
          }
        }
      }
    }

    const legacyMatch = line.match(/^(\s*)(alac|atmos|aac)-save-folder:(.*)$/);
    if (!legacyMatch) return line;

    const [, indent, key, rest] = legacyMatch;
    seenLegacy.add(key);
    const hashIndex = rest.indexOf('#');
    const comment = hashIndex >= 0 ? rest.slice(hashIndex) : '';
    return `${indent}${key}-save-folder: ${destPath}${comment ? '   ' + comment : ''}`;
  });

  if (hasPathsSection) {
    // Fill any missing audio keys inside the `paths:` block.
    const pathsIdx = lines.findIndex((l) => /^\s*paths:\s*(?:#.*)?$/.test(l));
    const missing = AUDIO_SAVE_KEYS.filter((k) => !seenPaths.has(k));
    if (pathsIdx !== -1 && missing.length > 0) {
      const baseIndent = ' '.repeat(pathsIndent + 2);
      lines.splice(pathsIdx + 1, 0, ...missing.map((k) => `${baseIndent}${k}: ${JSON.stringify(destPath)}`));
    }
  } else {
    // Legacy config: preserve keys the base config never defined.
    for (const key of AUDIO_SAVE_KEYS) {
      if (!seenLegacy.has(key)) lines.push(`${key}-save-folder: ${destPath}`);
    }
  }

  return lines.join('\n');
}

/**
 * Materialise a working directory containing a config.yaml that writes to
 * `destPath`, and return that directory.
 *
 * @param {string} baseCwd   amdl repository dir (source of the real config)
 * @param {string} destPath  absolute destination path
 * @param {string} workRoot  parent dir for generated work dirs
 * @returns {string} absolute working directory
 */
export function buildDestinationCwd(baseCwd, destPath, workRoot) {
  const baseConfigPath = join(baseCwd, 'config.yaml');
  if (!existsSync(baseConfigPath)) {
    throw new Error(`amdl config not found at ${baseConfigPath}`);
  }

  const modified = applyDestination(readFileSync(baseConfigPath, 'utf8'), destPath);

  // Stable per-destination dir so repeated jobs reuse the same generated config.
  const slug = createHash('sha1').update(destPath).digest('hex').slice(0, 12);
  const workdir = join(workRoot, slug);
  mkdirSync(workdir, { recursive: true });

  const configPath = join(workdir, 'config.yaml');
  writeFileSync(`${configPath}.tmp`, modified, 'utf8');
  renameSync(`${configPath}.tmp`, configPath);

  // amdl warns (but continues) without the example file; copying it keeps the
  // generated dir equivalent to running from the real repository.
  const examplePath = join(baseCwd, 'config.yaml.example');
  if (existsSync(examplePath)) {
    copyFileSync(examplePath, join(workdir, 'config.yaml.example'));
  }

  return workdir;
}
