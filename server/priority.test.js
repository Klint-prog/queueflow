'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  resolveTicketPriority,
  migrateServicePriority,
  insertWaitingTicket,
} = require('./priority');

const DEFAULTS = [
  { id: 'A', name: 'Geral', letter: 'A', color: '#00C6FF' },
  { id: 'B', name: 'Preferencial', letter: 'B', color: '#FFB300', priority: true },
  { id: 'C', name: 'Exames', letter: 'C', color: '#00E676' },
  { id: 'D', name: 'Retorno', letter: 'D', color: '#FF7043' },
];

function ticket(code, priority, status = 'waiting') {
  return { code, priority, status };
}

test('checkbox marca prioridade em serviço comum', () => {
  assert.equal(resolveTicketPriority(true, { id: 'A', name: 'Geral', letter: 'A' }), true);
  assert.equal(resolveTicketPriority(false, { id: 'A', name: 'Geral', letter: 'A' }), false);
  assert.equal(resolveTicketPriority(undefined, { id: 'A', letter: 'A' }), false);
});

test('serviço com priority: true entra na frente sem depender da letra', () => {
  assert.equal(resolveTicketPriority(false, { id: 'Z', name: 'Idoso', letter: 'Z', priority: true }), true);
  assert.equal(resolveTicketPriority(false, { id: 'B', name: 'Preferencial', letter: 'B' }), false);
  assert.equal(resolveTicketPriority(false, { id: 'B', name: 'Preferencial', letter: 'B', priority: false }), false);
});

test('checkbox e flag do serviço se somam', () => {
  assert.equal(resolveTicketPriority(true, { letter: 'B', priority: true }), true);
});

test('migração marca só o Preferencial padrão e preserva o resto', () => {
  const services = [
    { id: 'A', name: 'Geral', letter: 'A', color: '#00C6FF' },
    { id: 'B', name: 'Preferencial', letter: 'B', color: '#FFB300' },
    { id: 'C', name: 'Exames', letter: 'C', color: '#00E676' },
    { id: 'E', name: 'Preferencial', letter: 'E', color: '#fff' },
    { id: 'B', name: 'Outro', letter: 'B', color: '#000' },
    { id: 'F', name: 'Especial', letter: 'F', priority: false },
    { id: 'G', name: 'Urgente', letter: 'G', priority: true },
    null,
  ];
  assert.equal(migrateServicePriority(services, DEFAULTS), true);
  assert.equal(services[0].priority, undefined);
  assert.equal(services[1].priority, true);
  assert.equal(services[1].letter, 'B');
  assert.equal(services[2].priority, undefined);
  assert.equal(services[3].priority, undefined);
  assert.equal(services[4].priority, undefined);
  assert.equal(services[5].priority, false);
  assert.equal(services[6].priority, true);
});

test('migração não regrava estado que já tem a flag', () => {
  const services = [
    { id: 'B', name: 'Preferencial', letter: 'B', priority: true },
    { id: 'A', name: 'Geral', letter: 'A' },
  ];
  assert.equal(migrateServicePriority(services, DEFAULTS), false);
  assert.equal(migrateServicePriority(null, DEFAULTS), false);
  assert.equal(migrateServicePriority([], null), false);
});

test('senhas priority ficam na frente, na ordem em que foram emitidas', () => {
  const queue = [];
  insertWaitingTicket(queue, ticket('A001', false));
  insertWaitingTicket(queue, ticket('B001', true));
  insertWaitingTicket(queue, ticket('C001', false));
  insertWaitingTicket(queue, ticket('A002', true));
  assert.deepEqual(queue.map(t => t.code), ['B001', 'A002', 'A001', 'C001']);
  const next = queue.find(t => t.status === 'waiting');
  assert.equal(next.code, 'B001');
});

test('nova senha priority entra depois das priority que ainda esperam', () => {
  const queue = [
    ticket('B001', true, 'serving'),
    ticket('A001', true, 'waiting'),
    ticket('C001', false, 'waiting'),
  ];
  insertWaitingTicket(queue, ticket('B002', true));
  assert.deepEqual(queue.map(t => t.code), ['B001', 'A001', 'B002', 'C001']);
});

test('sem senha priority aguardando, a nova entra no início da fila', () => {
  const queue = [
    ticket('A001', true, 'serving'),
    ticket('C001', false, 'waiting'),
  ];
  insertWaitingTicket(queue, ticket('B001', true));
  assert.deepEqual(queue.map(t => t.code), ['B001', 'A001', 'C001']);
});
