import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

function quoteForm(page, fetchReply) {
  const html = readFileSync(new URL(`../${page}`, import.meta.url), 'utf8');
  const start = html.indexOf('    function bookingUrl(');
  const end = html.indexOf('    /* ── Multi-step functions', start);
  const nodes = {
    phone: { value: '(416) 555-0100' },
    email: { value: 'quote+test@example.test' },
    step1Cta: { setAttribute(name, value) { this[name] = value; } },
    step1Back: {},
    step1SubmitError: { hidden: true },
    step1SubmitErrorMessage: { focus() { this.focused = true; } },
    step1CtaLabel: { textContent: 'See Pricing' },
    step1ContinueOnline: {},
  };
  const requests = [];
  const events = [];
  const anchorEvents = [];
  const context = {
    document: {
      getElementById: id => nodes[id],
      body: { appendChild() {} },
      createElement: () => ({
        style: {},
        dispatchEvent(event) { anchorEvents.push(event.type); },
        click() { context.window.location.href = this.href; },
        remove() {},
      }),
    },
    window: { location: { href: '' } },
    location: { search: '?src=fixture' },
    firstName: 'Taylor',
    lastName: 'Example',
    selectedCityName: 'Toronto',
    selectedLocation: '22',
    selectedService: '8',
    selectedServiceName: 'Routine',
    LEAD_INTAKE_URL: 'https://intake.example.test/',
    LEAD_INTAKE_KEY: 'fixture',
    BOOKING_URL: 'https://booking.example.test/',
    URLSearchParams,
    AbortController,
    MouseEvent: class { constructor(type) { this.type = type; } },
    setTimeout(callback) { context.expire = callback; return 1; },
    clearTimeout() {},
    step1Submitting: false,
    step1SkipIntake: false,
    checkStep1Cta() { nodes.step1Cta.disabled = context.step1Submitting; },
    validate: () => true,
    gtag: (...args) => events.push(args),
    fetch: (url, options) => {
      requests.push({ url, body: JSON.parse(options.body) });
      return fetchReply(options);
    },
  };
  runInNewContext(html.slice(start, end), context);
  return { context, nodes, requests, events, anchorEvents };
}

for (const page of ['index.html', 'form.html']) {
  test(`${page}: one POST and the original prefilled destination on success`, async () => {
    let complete;
    const { context, nodes, requests, anchorEvents } = quoteForm(page, () => new Promise(resolve => {
      complete = resolve;
    }));
    const first = context.submitStep1();
    await context.submitStep1();
    assert.equal(requests.length, 1);
    assert.equal(nodes.step1Cta['aria-busy'], 'true');
    assert.equal(context.window.location.href, '');
    assert.equal(requests[0].body.src, 'fixture');
    complete({ ok: true, status: 201 });
    await first;
    assert.equal(context.window.location.href,
      'https://booking.example.test/?location=22&f_name=Taylor&l_name=Example&phone=4165550100&email=quote%2Btest%40example.test&service_id=8#elem_0_vi46');
    assert.equal(nodes.step1SubmitError.hidden, true);
    assert.equal(nodes.phone.readOnly, false);
    assert.deepEqual(anchorEvents, page === 'form.html' ? ['mousedown'] : []);
  });

  test(`${page}: a rejected POST shows the error and allows a retry`, async () => {
    let status = 403;
    const { context, nodes, requests, events } = quoteForm(page, async () => ({ ok: status === 201, status }));
    await context.submitStep1();
    assert.equal(context.window.location.href, '');
    assert.equal(nodes.step1SubmitError.hidden, false);
    assert.equal(nodes.step1SubmitErrorMessage.focused, true);
    assert.equal(nodes.step1CtaLabel.textContent, 'Try again');
    assert.equal(nodes.phone.value, '(416) 555-0100');
    assert.equal(nodes.step1ContinueOnline.hidden, false);
    assert.equal(JSON.stringify(events.at(-1)), '["event","lead_capture_failed",{"endpoint":"portal"}]');
    status = 201;
    await context.submitStep1();
    assert.equal(requests.length, 2);
    assert.match(context.window.location.href, /booking\.example\.test/);
  });

  const uncertainReplies = {
    'server error': async () => ({ ok: false, status: 503 }),
    'unexpected success status': async () => ({ ok: true, status: 200 }),
    'network failure': async () => { throw new TypeError('network'); },
    timeout: ({ signal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }),
  };
  for (const [failure, fetchReply] of Object.entries(uncertainReplies)) {
    test(`${page}: ${failure} offers online booking without a second POST`, async () => {
      const { context, nodes, requests } = quoteForm(page, fetchReply);
      const submitted = context.submitStep1();
      if (failure === 'timeout') context.expire();
      await submitted;
      assert.equal(context.window.location.href, '');
      assert.equal(nodes.step1SubmitError.hidden, false);
      assert.equal(nodes.step1CtaLabel.textContent, 'Continue to online booking');
      assert.equal(nodes.email.value, 'quote+test@example.test');
      await context.submitStep1();
      assert.match(context.window.location.href, /booking\.example\.test/);
      assert.equal(requests.length, 1);
    });
  }
}
