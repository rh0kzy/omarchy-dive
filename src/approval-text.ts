/** Render untrusted text as printable ASCII only, escaping every other code unit as \uXXXX. */
export function displayText(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    out += code >= 0x20 && code <= 0x7e ? value[i] : "\\u" + code.toString(16).padStart(4, "0");
  }
  return out;
}

/** Render one command token as printable ASCII, quoting it when it contains spaces or special characters. */
export function displayToken(value: string): string {
  if (/^[A-Za-z0-9_@%+=.,:/-]+$/.test(value)) return value;
  let out = '"';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    const char = value[i];
    if (char === '"') out += '\\"';
    else if (char === "\\") out += "\\\\";
    else if (code >= 0x20 && code <= 0x7e) out += char;
    else out += "\\u" + code.toString(16).padStart(4, "0");
  }
  return out + '"';
}

export function displayCommandLine(command: string, args: string[]): string {
  return [command, ...args].map(displayToken).join(" ");
}
