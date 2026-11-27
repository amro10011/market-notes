// Project paths + settings. Zero dependencies, Node stdlib only.
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Load ~/project/.env (gitignored, API keys) into process.env — but
 * never override a variable already set in the environment. Runs on
 * import, so every entry point (check.js, scripts, tests) gets the
 * keys without a dotenv dependency. Lines starting with '#' are
 * comments; values may be single- or double-quoted.
 */
export function loadEnv() {
  const file = join(rootDir(), '.env');
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const m = trimmed.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (!m) continue;
    if (process.env[m[1]] !== undefined) continue;
    let value = m[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    process.env[m[1]] = value;
  }
}
loadEnv();

export function rootDir() {
  return join(dirname(fileURLToPath(import.meta.url)), '..');
}

export function loadSettings() {
  const file = join(rootDir(), 'config', 'settings.json');
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** The live, user-editable product list (config/products.json). */
export function loadProducts() {
  const file = join(rootDir(), 'config', 'products.json');
  if (!existsSync(file)) return [];
  const data = JSON.parse(readFileSync(file, 'utf8'));
  return Array.isArray(data) ? data : data.products;
}

export function loadSlices() {
  const file = join(rootDir(), 'config', 'slices.json');
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** Slice N of the product list, by file position: products[N*size .. (N+1)*size). */
export function getSlice(products, sliceIndex, size = 1000) {
  return products.slice(sliceIndex * size, (sliceIndex + 1) * size);
}
