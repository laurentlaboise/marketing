// The article edit form keeps its tab, picker, and publish handlers in one
// inline script. A raw </script> inside a JavaScript string ends that tag
// early, so the browser never defines switchFormTab and every button on
// the page stops working.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const FORM = path.resolve(__dirname, '../src/views/content/articles/form.ejs');

test('article form inline script is not closed early by a generated </script>', () => {
  const src = fs.readFileSync(FORM, 'utf8');
  const open = src.indexOf('<script nonce="<%= cspNonce %>">');
  assert.ok(open !== -1, 'article form inline script is present');

  const bodyStart = src.indexOf('>', open) + 1;
  const close = src.indexOf('</script>', bodyStart);
  assert.ok(close > bodyStart, 'article form inline script has a closing tag');

  const script = src.slice(bodyStart, close);
  assert.match(script, /function switchFormTab\(/);
  assert.match(script, /publishToGitHub/);
  assert.match(script, /DOMContentLoaded/);
  assert.equal(
    script.includes('</script>'),
    false,
    'generated HTML must escape </script> inside the form script'
  );
});
