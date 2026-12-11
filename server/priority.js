'use strict';

// Prioridade de senha. A ordem da fila (senhas priority na frente, entre si
// na ordem de emissão) fica aqui para não divergir do comportamento antigo.

function resolveTicketPriority(requested, service) {
  return !!requested || !!(service && service.priority === true);
}

// Serviços salvos sem o campo continuam válidos. O Preferencial padrão
// (o serviço do estado inicial que já tem priority: true, casado por id e
// nome — não pela letra) recebe a flag. Um boolean já gravado não é alterado.
function migrateServicePriority(services, defaults) {
  if (!Array.isArray(services) || !Array.isArray(defaults)) return false;
  let changed = false;
  for (const svc of services) {
    if (!svc || typeof svc !== 'object') continue;
    if (typeof svc.priority === 'boolean') continue;
    const builtin = defaults.find(d =>
      d && d.priority === true && d.id === svc.id && d.name === svc.name
    );
    if (!builtin) continue;
    svc.priority = true;
    changed = true;
  }
  return changed;
}

function insertWaitingTicket(queue, ticket) {
  if (ticket.priority) {
    // insert after other priority tickets
    const lastPri = queue.reduceRight((acc, t, i) => acc === -1 && t.priority && t.status === 'waiting' ? i : acc, -1);
    queue.splice(lastPri + 1, 0, ticket);
  } else {
    queue.push(ticket);
  }
  return queue;
}

module.exports = {
  resolveTicketPriority,
  migrateServicePriority,
  insertWaitingTicket,
};
