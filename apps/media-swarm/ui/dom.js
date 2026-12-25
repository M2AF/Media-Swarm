export const $ = id => document.getElementById(id);
export function make(tag, props = {}, ...children) { const node = Object.assign(document.createElement(tag), props); node.append(...children.filter(child => child !== null)); return node; }
export const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };
