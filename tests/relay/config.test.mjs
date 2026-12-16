import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { NODES_MAX, PRODUCTION_RULES, REGION_NODES_MAX, REGIONS_MAX, regionRules, regions } from '../../api/relay/config.ts';

/** The example of Codeg's relay design (section 3.1): two regions, one of them behind its own api origin. */
const VALID = {
  v: 1,
  rev: 7,
  regions: [
    {
      id: 'cn',
      name: 'Mainland China',
      names: { 'zh-CN': '中国大陆', 'zh-TW': '中國大陸' },
      api: 'https://cn.spacering.net',
      shellDomain: 'cn.relay.spacering.net',
      nodes: [
        { id: 'cn-1', url: 'https://cn-1.relay.spacering.net' },
        { id: 'cn-2', url: 'https://cn-2.relay.spacering.net', weight: 2 },
      ],
    },
    {
      id: 'jp',
      name: 'Japan',
      names: { 'zh-CN': '日本' },
      api: 'https://spacering.net',
      shellDomain: 'jp.relay.spacering.net',
      nodes: [{ id: 'jp-1', url: 'https://jp-1.relay.spacering.net' }],
    },
  ],
};

const prod = (value) => regions(value, PRODUCTION_RULES);
/** A copy of VALID changed by `change`, which edits it in place. */
const changed = (change) => {
  const copy = structuredClone(VALID);
  change(copy);
  return copy;
};
const cn = (config) => config.regions[0];
const jp = (config) => config.regions[1];
/** A region named `id` with `count` nodes, each valid on its own. */
const region = (id, count) => ({
  id,
  name: id,
  api: 'https://spacering.net',
  shellDomain: `${id}.relay.spacering.net`,
  nodes: Array.from({ length: count }, (_, i) => ({ id: `${id}-${i}`, url: `https://${id}-${i}.relay.spacering.net` })),
});
const many = (regionCount, nodesEach) => ({ v: 1, rev: 1, regions: Array.from({ length: regionCount }, (_, i) => region(`r${i}`, nodesEach)) });

/** Every case is refused as a whole, by the rule it names. */
function refuses(cases, rules = PRODUCTION_RULES) {
  for (const [label, value, reason] of cases) {
    assert.throws(() => regions(value, rules), (err) => err instanceof Error && reason.test(err.message), label);
  }
}

test('regions: the design’s example passes, rebuilt from the fields the format defines', () => {
  assert.deepEqual(prod(VALID), VALID);
  assert.deepEqual(prod(JSON.stringify(VALID)), VALID, 'as JSON text (.dev.vars)');
  const extra = changed((c) => {
    c.note = 'x';
    cn(c).extra = 1;
    cn(c).retired = false;
    cn(c).nodes[0].extra = 1;
    delete jp(c).names;
  });
  const out = prod(extra);
  assert.equal(out.note, undefined);
  assert.deepEqual(Object.keys(out.regions[0]).sort(), ['api', 'id', 'name', 'names', 'nodes', 'shellDomain'], 'retired only when true');
  assert.deepEqual(out.regions[0].nodes[0], { id: 'cn-1', url: 'https://cn-1.relay.spacering.net' });
  assert.deepEqual(out.regions[1].names, {}, 'names default to none');
  assert.equal(prod(changed((c) => (jp(c).retired = true))).regions[1].retired, true);
  // bounds that are allowed
  for (const weight of [1, 100]) assert.equal(prod(changed((c) => (cn(c).nodes[0].weight = weight))).regions[0].nodes[0].weight, weight);
  assert.equal(prod(many(REGIONS_MAX, 1)).regions.length, REGIONS_MAX);
  assert.equal(prod(many(2, REGION_NODES_MAX)).regions.flatMap((r) => r.nodes).length, NODES_MAX);
  assert.equal(prod(changed((c) => (cn(c).id = 'a234567890123456'))).regions[0].id, 'a234567890123456', 'sixteen characters');
  // a names key spelled like a prototype stays plain data
  const proto = prod(changed((c) => (cn(c).names = JSON.parse('{"__proto__":"x"}'))));
  assert.deepEqual(Object.keys(proto.regions[0].names), ['__proto__']);
});

test('regions: missing, not JSON, or the wrong version or revision', () => {
  refuses([
    ['undefined', undefined, /not set/],
    ['empty', '', /not set/],
    ['null', null, /not set/],
    ['text', 'not json', /not JSON/],
    ['a list', [VALID], /not an object/],
    ['v 2', changed((c) => (c.v = 2)), /v is not 1/],
    ['v as text', changed((c) => (c.v = '1')), /v is not 1/],
    ['no v', changed((c) => delete c.v), /v is not 1/],
    ['rev 0', changed((c) => (c.rev = 0)), /rev/],
    ['rev negative', changed((c) => (c.rev = -1)), /rev/],
    ['rev fractional', changed((c) => (c.rev = 1.5)), /rev/],
    ['rev as text', changed((c) => (c.rev = '7')), /rev/],
    ['rev beyond safe integers', changed((c) => (c.rev = 2 ** 53)), /rev/],
    ['no rev', changed((c) => delete c.rev), /rev/],
  ]);
});

test('regions: 1–16 regions, 1–32 nodes each, at most 64 nodes in all', () => {
  refuses([
    ['no regions', changed((c) => (c.regions = [])), /regions/],
    ['regions not a list', changed((c) => (c.regions = { cn: VALID.regions[0] })), /regions/],
    ['17 regions', many(REGIONS_MAX + 1, 1), /regions/],
    ['a region not an object', changed((c) => (c.regions[1] = 'jp')), /not an object/],
    ['a region without nodes', changed((c) => (jp(c).nodes = [])), /nodes/],
    ['nodes not a list', changed((c) => delete jp(c).nodes), /nodes/],
    ['33 nodes in a region', many(1, REGION_NODES_MAX + 1), /nodes/],
    ['66 nodes in all', many(3, 22), /more than 64 nodes/],
    ['a node not an object', changed((c) => (jp(c).nodes[0] = 'jp-1')), /not an object/],
  ]);
});

test('regions: IDs are [a-z][a-z0-9-]{0,15}, never a host ID, and all different', () => {
  const bad = ['JP', '1jp', '-jp', 'j_p', 'j.p', '', 'a'.repeat(17), 'abcdefghijklmnopqrstuvwxyz', 'a234567abcdefghijklmnopqrs', 7, null];
  refuses([
    ...bad.map((id) => [`region id ${JSON.stringify(id)}`, changed((c) => (cn(c).id = id)), /is not \[a-z\]/]),
    ...bad.map((id) => [`node id ${JSON.stringify(id)}`, changed((c) => (cn(c).nodes[0].id = id)), /is not \[a-z\]/]),
    ['no region id', changed((c) => delete cn(c).id), /is not \[a-z\]/],
    ['two regions with one id', changed((c) => (jp(c).id = 'cn')), /used twice/],
    ['two nodes with one id, across regions', changed((c) => (jp(c).nodes[0].id = 'cn-1')), /used twice/],
    ['two nodes with one id, in a region', changed((c) => (cn(c).nodes[1].id = 'cn-1')), /used twice/],
    ['a node with a region’s id', changed((c) => (jp(c).nodes[0].id = 'cn')), /used twice/],
  ]);
});

test('regions: a node url is an https origin under .spacering.net, used once', () => {
  const urls = [
    'http://cn-1.relay.spacering.net',
    'https://cn-1.relay.spacering.net:8443',
    'https://cn-1.relay.spacering.net:443',
    'https://cn-1.relay.spacering.net/',
    'https://cn-1.relay.spacering.net/v1',
    'https://cn-1.relay.spacering.net?x=1',
    'https://cn-1.relay.spacering.net#x',
    'https://user@cn-1.relay.spacering.net',
    'https://user:pw@cn-1.relay.spacering.net',
    'https://CN-1.relay.spacering.net',
    'https://cn_1.relay.spacering.net',
    'https://cn-1.relay.example.com',
    'https://cn-1.relay.spacering.net.example.com',
    'https://cn-1relayspacering.net',
    'wss://cn-1.relay.spacering.net',
    'cn-1.relay.spacering.net',
    'http://127.0.0.1:7443',
    'http://localhost:7443',
    '',
    5,
  ];
  refuses([
    ...urls.map((url) => [`url ${JSON.stringify(url)}`, changed((c) => (cn(c).nodes[0].url = url)), /url is not an https origin/]),
    ['no url', changed((c) => delete cn(c).nodes[0].url), /url is not an https origin/],
    ['one url twice', changed((c) => (jp(c).nodes[0].url = 'https://cn-1.relay.spacering.net')), /url is used twice/],
  ]);
});

test('regions: api is https://spacering.net or an https origin under .spacering.net', () => {
  for (const api of ['https://spacering.net', 'https://cn.spacering.net', 'https://api.cn.spacering.net']) {
    assert.equal(prod(changed((c) => (cn(c).api = api))).regions[0].api, api);
  }
  const apis = [
    'http://spacering.net',
    'http://cn.spacering.net',
    'https://spacering.net/',
    'https://spacering.net/api',
    'https://cn.spacering.net:8443',
    'https://user@cn.spacering.net',
    'https://example.com',
    'https://evilspacering.net',
    'https://spacering.net.example.com',
    'https://CN.spacering.net',
    'http://localhost:4321',
    '',
    null,
  ];
  refuses([
    ...apis.map((api) => [`api ${JSON.stringify(api)}`, changed((c) => (cn(c).api = api)), /api is not/]),
    ['no api', changed((c) => delete cn(c).api), /api is not/],
  ]);
});

test('regions: shellDomain is a lowercase host under .spacering.net, one per region, apart from every node', () => {
  const domains = ['CN.relay.spacering.net', 'cn.relay.example.net', 'spacering.net', '.relay.spacering.net', 'cn..relay.spacering.net', 'cn_x.relay.spacering.net', 'https://cn.relay.spacering.net', 'cn.relay.spacering.net.', '-cn.relay.spacering.net', '', 7];
  refuses([
    ...domains.map((domain) => [`shellDomain ${JSON.stringify(domain)}`, changed((c) => (cn(c).shellDomain = domain)), /shellDomain is not/]),
    ['no shellDomain', changed((c) => delete cn(c).shellDomain), /shellDomain is not/],
    ['one shellDomain twice', changed((c) => (jp(c).shellDomain = 'cn.relay.spacering.net')), /shellDomain .* used twice/],
    ['a node at a shellDomain', changed((c) => (jp(c).nodes[0].url = 'https://cn.relay.spacering.net')), /under shellDomain/],
    ['a node under a shellDomain', changed((c) => (jp(c).nodes[0].url = 'https://x.cn.relay.spacering.net')), /under shellDomain/],
    ['a node under its own shellDomain', changed((c) => (jp(c).nodes[0].url = 'https://jp-1.jp.relay.spacering.net')), /under shellDomain/],
  ]);
});

test('regions: every shellDomain shares one parent, and every node lies under it', () => {
  // a node deeper under the parent passes
  assert.equal(prod(changed((c) => (jp(c).nodes[0].url = 'https://jp-1.x.relay.spacering.net'))).regions[1].nodes[0].url, 'https://jp-1.x.relay.spacering.net');
  refuses([
    ['two parents', changed((c) => (jp(c).shellDomain = 'jp.edge.spacering.net')), /share one parent/],
    ['a node outside the parent', changed((c) => (jp(c).nodes[0].url = 'https://jp-1.spacering.net')), /is not under relay\.spacering\.net/],
    ['a node under another branch', changed((c) => (jp(c).nodes[0].url = 'https://jp-1.edge.spacering.net')), /is not under relay\.spacering\.net/],
    ['a node at the parent itself', changed((c) => (jp(c).nodes[0].url = 'https://relay.spacering.net')), /is not under relay\.spacering\.net/],
  ]);
});

test('regions: weights 1–100, names in text, retired a boolean, at most 64 KiB', () => {
  const big = changed((c) => (cn(c).names = Object.fromEntries(Array.from({ length: 700 }, (_, i) => [`l${i}`, 'x'.repeat(100)]))));
  refuses([
    ...[0, 101, -1, 1.5, '2', null].map((weight) => [`weight ${JSON.stringify(weight)}`, changed((c) => (cn(c).nodes[0].weight = weight)), /weight is not/]),
    ['no name', changed((c) => delete cn(c).name), /has no name/],
    ['an empty name', changed((c) => (cn(c).name = '')), /has no name/],
    ['a name not text', changed((c) => (cn(c).name = 5)), /has no name/],
    ['names a list', changed((c) => (cn(c).names = ['中国大陆'])), /names/],
    ['names as text', changed((c) => (cn(c).names = '中国大陆')), /names/],
    ['an empty translation', changed((c) => (cn(c).names['zh-CN'] = '')), /names/],
    ['a translation not text', changed((c) => (cn(c).names['zh-CN'] = 5)), /names/],
    ['retired as text', changed((c) => (cn(c).retired = 'yes')), /retired/],
    ['retired as a number', changed((c) => (cn(c).retired = 1)), /retired/],
    ['larger than 64 KiB', big, /larger than 65536 bytes/],
  ]);
});

test('regions: loopback http only when the site itself runs on this machine', () => {
  assert.equal(regionRules('https://spacering.net').allowLoopbackHttp, false);
  assert.equal(regionRules('http://spacering.net').allowLoopbackHttp, false);
  assert.equal(regionRules('not a url').allowLoopbackHttp, false);
  for (const site of ['http://localhost:4321', 'http://127.0.0.1:8787', 'http://[::1]:4321']) assert.equal(regionRules(site).allowLoopbackHttp, true, site);
  const dev = regionRules('http://localhost:4321');
  assert.deepEqual({ ...dev, allowLoopbackHttp: false }, PRODUCTION_RULES, 'otherwise the production rules');

  const local = {
    v: 1,
    rev: 1,
    regions: [{ id: 'local', name: 'Local', api: 'http://localhost:4321', shellDomain: 'local.relay.spacering.net', nodes: [{ id: 'local-1', url: 'http://127.0.0.1:7443' }, { id: 'local-2', url: 'http://[::1]:7444' }] }],
  };
  assert.equal(regions(local, dev).regions[0].nodes.length, 2);
  refuses([['loopback in production', local, /api is not/]]);
  refuses(
    [
      ['another machine', changed((c) => (cn(c).nodes[0].url = 'http://192.168.1.5:7443')), /url is not/],
      ['a loopback path', changed((c) => (cn(c).nodes[0].url = 'http://127.0.0.1:7443/')), /url is not/],
      ['https on a port, off loopback', changed((c) => (cn(c).nodes[0].url = 'https://cn-1.relay.spacering.net:8443')), /url is not/],
      ['the domain rules still hold for the rest', changed((c) => (jp(c).shellDomain = 'jp.edge.spacering.net')), /share one parent/],
    ],
    dev,
  );
});

test('regions: the default in .dev.vars.example passes, and matches the one deployed first', () => {
  const line = readFileSync(new URL('../../.dev.vars.example', import.meta.url), 'utf8').split('\n').find((l) => l.startsWith('RELAY_REGIONS='));
  assert.ok(line);
  const config = prod(line.slice('RELAY_REGIONS='.length));
  assert.deepEqual(config, {
    v: 1,
    rev: 1,
    regions: [
      {
        id: 'jp',
        name: 'Japan',
        names: { 'zh-CN': '日本', 'zh-TW': '日本', ja: '日本', ko: '일본' },
        api: 'https://spacering.net',
        shellDomain: 'jp.relay.spacering.net',
        nodes: [{ id: 'jp-1', url: 'https://jp-1.relay.spacering.net' }],
      },
    ],
  });
});
