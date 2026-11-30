'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough, Writable } = require('node:stream');
const hiddenPassword = require('../services/terminal-password');

async function enter(inputText) {
  const originalInput = Object.getOwnPropertyDescriptor(process, 'stdin');
  const originalOutput = Object.getOwnPropertyDescriptor(process, 'stdout');
  const input = new PassThrough();
  input.isTTY = true;
  input.setRawMode = () => {};
  let outputText = '';
  const output = new Writable({ write(chunk, encoding, done) { outputText += chunk.toString(); done(); } });
  output.isTTY = true;
  Object.defineProperty(process, 'stdin', { configurable: true, value: input });
  Object.defineProperty(process, 'stdout', { configurable: true, value: output });
  try {
    const result = hiddenPassword('Password: ');
    input.write(inputText);
    return { password: await result, output: outputText };
  } finally {
    Object.defineProperty(process, 'stdin', originalInput);
    Object.defineProperty(process, 'stdout', originalOutput);
    input.destroy();
    output.destroy();
  }
}

test('hidden input preserves spaces and Unicode without echoing or line endings', async () => {
  const result = await enter(' é test \r\n');
  assert.equal(result.password, ' é test ');
  assert.equal(result.output, 'Password: \n');
});

test('hidden input rejects remaining control characters', async () => {
  await assert.rejects(enter('pass\u0085word\r'), { code: 'INVALID_PASSWORD_INPUT' });
});
