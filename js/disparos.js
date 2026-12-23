/* LP de disparos: exemplos de mensagem e simulador de retorno. O formulário é o mesmo js/app.js da LP principal. */
(function () {
  var CC = window.CC;
  var $ = function (s) { return document.querySelector(s); };

  /* ---------------- Exemplos de mensagem ---------------- */
  var USOS = {
    reativar: ['Oi, Marina! Faz um tempo que você não aparece por aqui. Separamos uma condição especial para a sua volta, válida até sexta. Quer ver?', ['Quero ver', 'Parar de receber'], 'Quero ver'],
    promocao: ['Oi, Marina! A coleção nova chegou hoje, e quem já é cliente vê primeiro. Posso te mandar as fotos?', ['Manda as fotos', 'Parar de receber'], 'Manda as fotos'],
    orcamento: ['Oi, Marina! O orçamento que você pediu ainda está valendo. Ficou alguma dúvida para a gente fechar?', ['Quero fechar', 'Tenho uma dúvida'], 'Quero fechar'],
    avisos: ['Oi, Marina! Passando para lembrar do seu horário amanhã, às 14h. Podemos confirmar?', ['Confirmar', 'Remarcar'], 'Confirmar']
  };
  var tabs = [].slice.call(document.querySelectorAll('.uso')), chat = $('#foneChat');
  function mostrar(id) {
    var u = USOS[id];
    chat.innerHTML = '';
    [['fone-bub', u[0]]].concat(u[1].map(function (b) { return ['fone-btn', b]; }), [['fone-res', u[2]]]).forEach(function (x) {
      var d = document.createElement('div'); d.className = x[0]; d.textContent = x[1]; chat.appendChild(d);
    });
    tabs.forEach(function (t) {
      var on = t.dataset.uso === id;
      t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1;
      if (on) chat.setAttribute('aria-labelledby', t.id);
    });
  }
  tabs.forEach(function (t, i) {
    t.addEventListener('click', function () { mostrar(t.dataset.uso); CC.track('disparos_exemplo', { exemplo: t.dataset.uso }); });
    t.addEventListener('keydown', function (e) {
      var d = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
      if (!d) return;
      e.preventDefault();
      var n = tabs[(i + d + tabs.length) % tabs.length]; n.focus(); n.click();
    });
  });
  mostrar('reativar');

  /* ---------------- Simulador ----------------
     Conta só com o que a pessoa informou. O custo é o do template de Marketing da Meta (valor em data-custo). */
  var sim = $('#sim'), custoMsg = parseFloat(sim.dataset.custo), usou = false;
  var num = function (v) { return Math.round(v).toLocaleString('pt-BR'); };
  var reais = function (v) { return 'R$ ' + num(v); };
  function calcular() {
    var base = +$('#sBase').value, em100 = +$('#sTaxa').value, ticket = +$('#sTicket').value;
    var vendas = Math.round(base * em100 / 100), fatura = vendas * ticket, custo = base * custoMsg, volta = fatura / custo;
    $('#oBase').textContent = num(base);
    $('#oTaxa').textContent = em100.toLocaleString('pt-BR');
    $('#oTicket').textContent = reais(ticket);
    $('#rFatura').textContent = reais(fatura);
    $('#rVendas').textContent = num(vendas);
    $('#rCusto').textContent = reais(custo);
    var v = $('#rVolta');
    v.classList.toggle('neg', volta < 1);
    v.textContent = volta < 1
      ? 'Com esses números o envio custa mais do que vende. Vale escolher melhor para quem mandar.'
      : 'Cada R$ 1 pago à Meta volta como R$ ' + volta.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' em vendas';
  }
  sim.addEventListener('input', calcular);
  sim.addEventListener('change', function () {
    if (usou) return;
    usou = true; CC.track('disparos_simulador', { base: +$('#sBase').value });
  });
  calcular();
})();
