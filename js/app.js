(function () {
  var CC = window.CC, C = CC.cfg, track = CC.track;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  var ARROW = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
  var WHATS = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm5.8 14.1c-.2.7-1.4 1.3-2 1.4-.5.1-1.2.1-1.9-.1-.4-.1-1-.3-1.7-.6-3-1.3-4.9-4.3-5-4.5-.2-.2-1.2-1.6-1.2-3 0-1.4.8-2.1 1-2.4.3-.3.6-.3.8-.3h.6c.2 0 .4 0 .7.5l.9 2.2c.1.2.1.4 0 .6l-.3.6-.5.5c-.2.2-.3.4-.1.7.2.3.8 1.3 1.7 2.1 1.2 1 2.1 1.4 2.5 1.5.3.1.5.1.7-.1l.8-1c.2-.3.4-.2.7-.1l2 1c.3.1.5.2.6.3.1.1.1.7-.1 1.4Z"/></svg>';
  var FORM_ID = 'quiz_qualificacao';

  $('#year').textContent = new Date().getFullYear();
  $('#privacyLink').href = C.privacyUrl;

  /* ---------------- Debug (?debug=1) ---------------- */
  if (CC.debug) {
    var panel = document.createElement('div');
    panel.className = 'dbg';
    panel.innerHTML = '<b>dataLayer (debug)</b>';
    document.body.appendChild(panel);
    CC.log = function (p) {
      var d = document.createElement('div');
      var rest = Object.assign({}, p); delete rest.event; delete rest.funnel; delete rest.lead_id;
      d.innerHTML = '<b>' + p.event + '</b> ' + JSON.stringify(rest).replace(/</g, '&lt;');
      panel.insertBefore(d, panel.children[1] || null);
    };
  }

  /* ---------------- Etapas ----------------
     Ordem: equipe → cargo (os dois filtros) → empresa → dor → contato (nome + WhatsApp + e-mail) → segmento.
     O lead nasce na etapa de contato: a partir dela é salvo como 'partial' (Supabase) a cada resposta,
     e vira 'complete' na última etapa. A conversão (generate_lead / Lead na Meta) dispara uma vez só,
     na etapa de contato; o complete reaproveita o mesmo event_id e não dispara de novo.
     Quem marca "Só eu" ou "Não tenho empresa" encerra ali, sem lead e sem conversão.
     O id de cada etapa é também o nome do campo no lead enviado ao Supabase. */
  var STEPS = [
    { id: 'atendentes', type: 'single',
      title: 'Quantas pessoas respondem o WhatsApp da sua empresa hoje, contando com você?',
      options: [['2-5', '2 a 5'], ['6-10', '6 a 10'], ['11+', 'Mais de 10'], ['1', 'Só eu']] },
    { id: 'cargo', type: 'single',
      title: 'Qual é o seu cargo na empresa?',
      options: [['dono_socio', 'Dono(a) ou sócio(a)'], ['gestor', 'Gerente ou coordenador(a)'],
                ['atendente_vendedor', 'Atendente ou vendedor(a)'], ['sem_empresa', 'Não tenho empresa']] },
    { id: 'empresa', type: 'input',
      title: 'Qual é o nome da sua empresa ou o @ do Instagram dela?',
      input: { type: 'text', ac: 'organization', ph: 'Ex.: Loja Bella ou @lojabella' },
      err: 'Informe o nome da empresa ou o @ do Instagram.',
      ok: function (v) { return v.length >= 1; } },
    { id: 'principal_dor', type: 'single',
      title: 'O que você quer resolver com mais urgência?',
      options: [['ver_atendimento', 'Saber o que acontece no meu atendimento'],
                ['demora_whatsapp', 'Parar de perder cliente por demora no WhatsApp'],
                ['ia_atendimento', 'Colocar IA para atender meus clientes'],
                ['disparo_base', 'Fazer disparos em massa para a minha base de clientes'],
                ['api_oficial', 'Ter o WhatsApp oficial da empresa, sem risco de bloqueio']] },
    { id: 'contato', type: 'contact',
      title: 'Para onde enviamos o seu diagnóstico?',
      cta: 'Continuar' },
    { id: 'segmento', type: 'single',
      title: 'Para finalizar, qual é o segmento da sua empresa?',
      options: [['advocacia', 'Escritório de advocacia'], ['saude', 'Clínica / saúde'], ['varejo', 'Varejo / loja / mercado'],
                ['servicos', 'Serviços'], ['industria', 'Indústria'], ['outro', 'Outro']] }
  ];
  var PHONE_STEP = { id: 'whatsapp', input: { type: 'tel', ac: 'tel-national', mode: 'numeric', ph: 'DDD + celular', ddi: true } };
  function emailOk(v) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v); }

  // Nome da empresa: barra respostas que não são empresa ("não", "eu", "sei lá", número, e-mail...)
  var EMPRESA_RUIM = ['nao', 'nenhuma', 'nenhum', 'nao tenho', 'nao tem', 'eu', 'sei la', 'autonomo', 'autonoma',
                      'teste', 'empresa', 'nada', 'familia', 'particular', 'pessoal', 'ok'];
  function empresaOk(v) {
    var t = String(v || '').trim();
    if (/\S+@\S+\.\S+/.test(t)) return false;           // e-mail
    if (/^[\d\s().+\-\/]+$/.test(t)) return false;       // só números (telefone, CPF)
    var n = t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9@ ]/g, '').replace(/\s+/g, ' ').trim();
    if (n.replace(/[@ ]/g, '').length < 3) return false;
    return EMPRESA_RUIM.indexOf(n.replace(/^@/, '')) < 0 && /[a-z]/.test(n);
  }

  var state = { i: -1, resume: 0, started: false, submitted: false, partialSent: false, leadEventId: '',
                answers: {}, stepStart: 0, formStart: 0, origin: '' };
  var quiz = $('#quiz'), body = $('#quizBody');

  /* ---------------- WhatsApp: só celular brasileiro, (DDD) 9XXXX-XXXX ----------------
     Na tela: [+55 fixo] [campo com DDD + celular]. O campo aceita no máximo 11 dígitos e o 3º dígito
     (primeiro depois do DDD) tem que ser 9. Quem digita o 55 do país tem ele removido na hora; quem repete
     o DDD tem o dígito recusado. Nos dois casos aparece um aviso.
     Só quando o navegador autopreenche ou a pessoa cola o número inteiro (ex.: +55 11 91234-5678)
     o 55 da frente é removido sozinho. */
  var DDDS = ('11 12 13 14 15 16 17 18 19 21 22 24 27 28 31 32 33 34 35 37 38 41 42 43 44 45 46 47 48 49 ' +
              '51 53 54 55 61 62 63 64 65 66 67 68 69 71 73 74 75 77 79 81 82 83 84 85 86 87 88 89 ' +
              '91 92 93 94 95 96 97 98 99').split(' ');
  function phoneDigits(v) { return String(v || '').replace(/\D/g, '').slice(0, 11); }
  function phoneOk(v) {
    var d = phoneDigits(v);
    return d.length === 11 && DDDS.indexOf(d.slice(0, 2)) > -1 && d[2] === '9';
  }
  // Sempre no molde do celular (__) _____-____, preenchendo da esquerda para a direita
  var PHONE_MASK = '(__) _____-____';
  function maskPhone(v) {
    var d = phoneDigits(v);
    if (!d) return '';
    if (d.length <= 2) return '(' + d;
    if (d.length <= 7) return '(' + d.slice(0, 2) + ') ' + d.slice(2);
    return '(' + d.slice(0, 2) + ') ' + d.slice(2, 7) + '-' + d.slice(7);
  }
  var FLAG_BR = '<svg viewBox="0 0 28 20" aria-hidden="true"><rect width="28" height="20" rx="3" fill="#229e45"/><path d="M14 2.5 25.5 10 14 17.5 2.5 10z" fill="#f8e509"/><circle cx="14" cy="10" r="4.6" fill="#2b49a3"/></svg>';
  function phoneField(step) {
    var f = step.input;
    return '<div class="field field-phone"><div class="phone">' +
      '<span class="ddi" title="Brasil (+55)">' + FLAG_BR + '<b>+55</b></span>' +
      '<div class="ph-in"><input id="f_' + step.id + '" name="' + step.id + '" type="' + f.type + '" inputmode="' + f.mode + '" autocomplete="' + f.ac + '" placeholder="' + f.ph + '" aria-describedby="tip_' + step.id + '">' +
      '<span class="ghost" aria-hidden="true"></span></div></div><div class="err"></div><div class="tip" id="tip_' + step.id + '" aria-live="polite"></div></div>';
  }
  function setupPhone(el, step, input, wrap) {
    var tipBox = $('.tip', el), ghost = $('.ghost', el), typed = false, prev = '';
    function setTip(t) { tipBox.textContent = t; wrap.classList.toggle('has-tip', !!t); }
    // Molde (__) _____-____ desenhado por trás do texto: o que já foi digitado fica invisível nele
    function drawMask() {
      var v = input.value;
      ghost.innerHTML = '<span class="t">' + v + '</span>' + PHONE_MASK.slice(v.length);
      wrap.classList.toggle('masking', document.activeElement === input || !!v);
    }
    input.addEventListener('focus', drawMask);
    input.addEventListener('blur', drawMask);

    if (state.answers[step.id]) {
      input.value = maskPhone(state.answers[step.id]); prev = phoneDigits(input.value);
      wrap.classList.toggle('valid', phoneOk(input.value));
    }
    drawMask();
    input.addEventListener('input', function () {
      var d = input.value.replace(/\D/g, '').replace(/^0+/, ''), tip = '';
      // Colou ou autopreencheu o número inteiro: tira o 55 do país
      if (d.length - prev.length > 1 && d.length > 11 && d.slice(0, 2) === '55') d = d.slice(2);
      // Depois do DDD só entra 9: barra o 55 digitado e o DDD repetido
      // (55 seguido de algo que não é 9 só pode ser o código do país: ele sai e a pessoa segue digitando o DDD)
      if (d.length >= 3 && d[2] !== '9' && d.slice(0, 2) === '55') {
        d = d.slice(2);
        tip = 'O +55 já está incluído, não precisa digitar. Continue pelo DDD.';
      }
      if (d.length >= 3 && d[2] !== '9') {
        d = d.slice(0, 2) + d.slice(2).replace(/^[^9]+/, '');
        tip = 'Depois do DDD, o celular começa com 9. Não precisa repetir o DDD.';
      }
      d = d.slice(0, 11);
      input.value = maskPhone(d); prev = d; drawMask();
      if (tip) setTip(tip); else if (d.length < 3 || d.length === 11) setTip('');
      wrap.classList.remove('invalid');
      wrap.classList.toggle('valid', phoneOk(d));
      if (!typed) { typed = true; track('form_field_start', { form_id: FORM_ID, field_name: step.id }); }
    });
    return {
      value: function () { return input.value.trim(); },
      first: function () { return input; },
      error: function () {
        var d = phoneDigits(input.value);
        if (d.length >= 2 && DDDS.indexOf(d.slice(0, 2)) < 0) return 'DDD inválido. Confira o DDD da sua cidade.';
        return 'Informe DDD + celular com 9 dígitos. Ex.: (11) 91234-5678';
      }
    };
  }
  function phoneE164() { return '+55' + phoneDigits(state.answers.whatsapp); }
  // Formato do Google (Enhanced Conversions); o mesmo objeto alimenta a Correspondência Avançada do Meta.
  // O hash é feito pelas tags no GTM.
  function userData() {
    var a = state.answers, names = (a.nome || '').split(/\s+/);
    var u = { phone_number: phoneE164(), address: { country: 'BR' } };
    if (a.email) u.email = a.email.toLowerCase();
    if (a.nome) { u.address.first_name = names[0]; if (names.length > 1) u.address.last_name = names.slice(1).join(' '); }
    return u;
  }

  /* ---------------- CTAs ---------------- */
  document.querySelectorAll('[data-cta]').forEach(function (b) {
    b.addEventListener('click', function () {
      track('cta_click', { cta_location: b.dataset.cta, cta_text: b.textContent.trim() });
      openQuiz(b.dataset.cta);
    });
  });

  function openQuiz(origin) {
    quiz.classList.add('open');
    document.body.classList.add('locked');
    pushHist();
    if (!state.started) {
      state.started = true; state.origin = origin; state.formStart = Date.now();
      track('form_start', { form_id: FORM_ID, cta_location: origin, form_resumed: state.resume > 0 });
    }
    go(state.i < 0 ? state.resume : state.i);
  }

  /* ---------------- Navegação ---------------- */
  function go(i, dir) {
    state.i = i; state.stepStart = Date.now();
    var step = STEPS[i];
    $('#stepCount').textContent = i === STEPS.length - 1 ? 'Última pergunta' : 'Etapa ' + (i + 1) + ' de ' + STEPS.length;
    $('#barFill').style.width = ((i + .5) / STEPS.length * 100) + '%';
    $('#backLabel').textContent = i === 0 ? 'Fechar' : 'Voltar';
    body.innerHTML = '';
    body.appendChild(step.type === 'input' ? renderInput(step) : step.type === 'contact' ? renderContact(step) : renderQuestion(step));
    quiz.scrollTop = 0;
    track('form_step_view', { form_id: FORM_ID, step_number: i + 1, step_name: step.id, step_direction: dir || 'forward' });
  }

  function stepBack(method) {
    track('form_step_back', { from_step_number: state.i + 1, from_step_name: STEPS[state.i].id, back_method: method });
    go(state.i - 1, 'back');
  }
  function closeQuiz(method) {
    track('form_close', { step_number: 1, step_name: STEPS[0].id, close_method: method });
    quiz.classList.remove('open'); document.body.classList.remove('locked');
  }
  $('#backBtn').addEventListener('click', function () {
    if (state.i > 0) return stepBack('button');
    closeQuiz('button');
    try { history.back(); } catch (e) {} // consome a entrada de histórico criada ao abrir
  });

  // Botão/gesto "voltar" do celular: volta uma etapa em vez de sair da página e perder o lead
  function pushHist() { try { history.pushState({ ccQuiz: true }, ''); } catch (e) {} }
  window.addEventListener('popstate', function () {
    if (!quiz.classList.contains('open') || state.submitted) return;
    if (state.i > 0) { pushHist(); stepBack('browser'); } else closeQuiz('browser');
  });

  function complete(step, value, valueLabel) {
    state.answers[step.id] = value;
    var last = state.i === STEPS.length - 1;
    var p = { form_id: FORM_ID, step_number: state.i + 1, step_name: step.id,
              step_time_seconds: Math.round((Date.now() - state.stepStart) / 1000) };
    // Etapas de digitação não levam o valor neste evento (o WhatsApp é dado pessoal)
    if (step.type !== 'input') { p.step_answer = value; p.step_answer_label = valueLabel; }
    if (step.optional) p.step_skipped = !value;
    track('form_step_complete', p);

    // Filtros: quem atende sozinho ou não tem empresa encerra aqui (sem lead e sem conversão)
    if (step.id === 'atendentes' && value === '1') return disqualify(step, 'atendentes_1');
    if (step.id === 'cargo' && value === 'sem_empresa') return disqualify(step, value);

    // O lead nasce na etapa de contato: dali em diante é salvo como parcial a cada resposta
    // A conversão dispara uma vez, quando o contato é enviado (event_id fica guardado no lead)
    if (!last) {
      if (state.answers.whatsapp) {
        var firstTime = !state.leadEventId;
        if (firstTime) state.leadEventId = CC.uid('lead');
        var lp = saveLead('partial', step.id); state.partialSent = true;
        if (firstTime) convert(lp);
      } else {
        saveProgress('partial', step); // antes do contato: só a etapa, sem dado pessoal (planilha da Growth)
      }
      return go(state.i + 1);
    }
    var firstC = !state.leadEventId;
    if (firstC) state.leadEventId = CC.uid('lead');
    var lc = saveLead('complete', step.id);
    if (firstC) convert(lc);
    finish(lc);
  }

  /* ---------------- Lead: persistência e webhook ----------------
     A cada etapa concluída o lead é reenviado com o mesmo lead_id (o destino deve fazer upsert por lead_id).
     stage = 'partial' enquanto o formulário não terminou, 'complete' na última etapa. */
  // empresa e funnel vão para as colunas empresa e funil de lp_forms_leads (migração 20261201).
  function saveLead(stage, lastStep) {
    var a = state.answers, meta = CC.metaIds();
    var lead = {
      lead_id: CC.leadId, stage: stage, last_step: lastStep, steps_total: STEPS.length,
      event_id: state.leadEventId, visitor_id: CC.visitorId, updated_at: new Date().toISOString(),
      funnel: C.funnel,
      whatsapp: phoneE164(), nome: a.nome || '', empresa: a.empresa || '', email: (a.email || '').toLowerCase(), cargo: a.cargo || '', atendentes: a.atendentes || '',
      volume_atendimentos: a.volume_atendimentos || '', segmento: a.segmento || '', principal_dor: a.principal_dor || '',
      attribution: CC.attr.session, first_touch: CC.attr.first,
      fbp: meta.fbp, fbc: meta.fbc, page_url: location.href, user_agent: navigator.userAgent
    };
    CC.sset('sessionStorage', 'cc_lead', JSON.stringify(lead));
    // Supabase: upsert por lead_id. keepalive garante o envio mesmo se a pessoa fechar a página logo em seguida.
    if (C.supabaseUrl && C.supabaseAnonKey) {
      fetch(C.supabaseUrl.replace(/\/+$/, '') + '/rest/v1/rpc/lp_forms_salvar_lead', {
        method: 'POST', keepalive: true,
        headers: { 'Content-Type': 'application/json', apikey: C.supabaseAnonKey, Authorization: 'Bearer ' + C.supabaseAnonKey },
        body: JSON.stringify({ p_lead: lead })
      })
        .then(function (r) { track('lead_delivery', { delivery_target: 'supabase', lead_stage: stage, last_step: lastStep, delivery_status: r.ok ? 'success' : 'http_' + r.status }); })
        .catch(function () { track('lead_delivery', { delivery_target: 'supabase', lead_stage: stage, last_step: lastStep, delivery_status: 'network_error' }); });
    }
    if (C.webhookUrl) {
      fetch(C.webhookUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(lead), keepalive: true })
        .then(function (r) { track('lead_delivery', { lead_stage: stage, last_step: lastStep, delivery_status: r.ok ? 'success' : 'http_' + r.status }); })
        .catch(function () { track('lead_delivery', { lead_stage: stage, last_step: lastStep, delivery_status: 'network_error' }); });
    }
    return lead;
  }

  /* ---------------- Progresso antes do contato (planilha da Growth) ----------------
     Até a etapa de contato não existe lead. Para a Growth ver onde as pessoas param, cada etapa respondida
     (e a desqualificação) vai para lp_forms_progresso SEM nome, WhatsApp ou e-mail. Não vai ao CRM nem à
     retomada; só à planilha, na mesma linha (lead_id) que o lead ganha se terminar o contato. */
  function saveProgress(stage, step, reason) {
    if (!C.supabaseUrl || !C.supabaseAnonKey) return;
    var a = state.answers;
    var p = {
      lead_id: CC.leadId, funnel: C.funnel, stage: stage, last_step: step.id,
      step_number: state.i + 1, steps_total: STEPS.length,
      atendentes: a.atendentes || '', cargo: a.cargo || '', empresa: a.empresa || '', segmento: a.segmento || '',
      principal_dor: a.principal_dor || '', motivo: reason || '',
      tempo_formulario_s: Math.round((Date.now() - state.formStart) / 1000),
      attribution: CC.attr.session
    };
    fetch(C.supabaseUrl.replace(/\/+$/, '') + '/rest/v1/rpc/lp_forms_salvar_progresso', {
      method: 'POST', keepalive: true,
      headers: { 'Content-Type': 'application/json', apikey: C.supabaseAnonKey, Authorization: 'Bearer ' + C.supabaseAnonKey },
      body: JSON.stringify({ p: p })
    }).catch(function () {});
  }

  /* ---------------- Desqualificado ----------------
     Acontece antes do WhatsApp, então não existe lead: nada vai para o CRM ou a Meta. Fica só o progresso
     anônimo (planilha) e o evento lead_desqualificado (GA4), que contam quantos saíram e por quê. A resposta fica
     na sessão: se a pessoa recarregar a página, volta para a mesma tela em vez de tentar outra resposta. */
  function disqualify(step, reason) {
    state.submitted = true;
    saveProgress('disqualified', step, reason);
    var lead = { stage: 'disqualified', last_step: step.id, reason: reason, nome: '' };
    CC.sset('sessionStorage', 'cc_lead', JSON.stringify(lead));
    track('lead_desqualificado', { form_id: FORM_ID, disqualify_reason: reason, step_number: state.i + 1, step_name: step.id,
      form_time_seconds: Math.round((Date.now() - state.formStart) / 1000), cta_location: state.origin });
    try { window.cm && cm('track', 'lead_desqualificado', { motivo: reason }); } catch (e) {}
    showDisqualified(lead);
  }
  function showDisqualified(lead) {
    quiz.classList.add('open'); document.body.classList.add('locked');
    quiz.classList.add('is-done');
    $('#barFill').style.width = '100%';
    $('#sticky').style.display = 'none';
    var first = (lead.nome || '').split(/\s+/)[0];
    first = first.charAt(0).toUpperCase() + first.slice(1);
    body.innerHTML = '<div class="step done">' +
      '<h2>Obrigado' + (first ? ', ' + escapeHtml(first) : '') + '!</h2>' +
      (lead.reason === 'sem_empresa'
        ? '<p>A ChatClean foi feita para empresas que atendem clientes pelo WhatsApp.</p>' +
          '<p>Quando você abrir a sua empresa, vamos adorar ajudar no seu atendimento.</p>'
        : '<p>A ChatClean foi feita para empresas com uma equipe atendendo clientes no WhatsApp.</p>' +
          '<p>Quando a sua equipe crescer, vamos adorar ajudar no seu atendimento.</p>') + '</div>';
    quiz.scrollTop = 0;
  }

  // A = dono/sócio ou gestor com 2 ou mais atendentes. B = qualquer outro lead que chegou ao fim.
  function leadTier(lead) {
    var decide = lead.cargo === 'dono_socio' || lead.cargo === 'gestor';
    var equipe = ['2-5', '6-10', '11+', '11-20', '21+'].indexOf(lead.atendentes) > -1;
    return decide && equipe ? 'A' : 'B';
  }

  // Conversão (generate_lead + lead_qualificado): roda uma vez, quando o contato é enviado
  function convert(lead) {
    track('generate_lead', {
      form_id: FORM_ID,
      event_id: lead.event_id,
      lead_stage: lead.stage,
      lead_has_email: !!lead.email,
      lead_atendentes: lead.atendentes,
      lead_volume_atendimentos: lead.volume_atendimentos,
      lead_segmento: lead.segmento,
      lead_principal_dor: lead.principal_dor,
      lead_cargo: lead.cargo,
      form_time_seconds: Math.round((Date.now() - state.formStart) / 1000),
      cta_location: state.origin,
      fbp: lead.fbp, fbc: lead.fbc,
      lead_tier: leadTier(lead),
      user_data: userData()
    });
    // Lead A (dono/sócio ou gestor + 2 ou mais atendentes): evento próprio para otimizar a Meta só com esse perfil.
    // Usa o mesmo event_id do generate_lead, então se as duas tags mandarem Lead para a Meta ela deduplica.
    if (leadTier(lead) === 'A') {
      track('lead_qualificado', {
        form_id: FORM_ID,
        event_id: lead.event_id,
        lead_tier: 'A',
        lead_atendentes: lead.atendentes,
        lead_volume_atendimentos: lead.volume_atendimentos,
        lead_segmento: lead.segmento,
        lead_principal_dor: lead.principal_dor,
        lead_cargo: lead.cargo,
        cta_location: state.origin,
        fbp: lead.fbp, fbc: lead.fbc,
        user_data: userData()
      });
    }
  }

  function finish(lead) {
    state.submitted = true;
    // Transição curta antes da tela final (a conversão já foi registrada no envio do contato)
    quiz.classList.add('is-done');
    $('#barFill').style.width = '100%';
    body.innerHTML = '<div class="step analyzing"><div class="spinner" aria-hidden="true"></div>' +
      '<h2>Montando o seu diagnóstico</h2><ul>' +
      ['Tamanho da sua equipe', 'Perfil do seu segmento', 'Principal dor do atendimento']
        .map(function (t) { return '<li>' + CHECK + '<span>' + t + '</span></li>'; }).join('') + '</ul></div>';
    quiz.scrollTop = 0;
    setTimeout(function () { showDone(lead, false); }, 2000);
  }

  /* ---------------- Render: etapa de digitação ---------------- */
  function renderInput(step) {
    var el = document.createElement('form');
    el.className = 'step step-input'; el.noValidate = true;
    el.setAttribute('data-cm-ignore', ''); // ClickMetrics: o lead é enviado manualmente no finish()
    var f = step.input;
    el.innerHTML = '<h2><label for="f_' + step.id + '">' + step.title + '</label></h2><p class="hint">' + (step.hint || '') + '</p>' +
      (f.ddi ? phoneField(step) :
      '<div class="field"><input id="f_' + step.id + '" name="' + step.id + '" type="' + f.type + '" autocomplete="' + f.ac + '" placeholder="' + f.ph + '"' +
      (f.mode ? ' inputmode="' + f.mode + '"' : '') + '><div class="err">' + step.err + '</div></div>') +
      '<button class="btn btn-block" type="submit">' + (step.cta || 'Continuar') + ' ' + ARROW + '</button>' +
      (step.optional ? '<button class="link-btn skip" type="button">Pular esta etapa</button>' : '') +
      (step.consent ? '<p class="privacy">Ao continuar, você concorda em receber o contato da ChatClean pelo WhatsApp. <a href="' + C.privacyUrl + '" target="_blank" rel="noopener">Política de Privacidade</a>.</p>' : '');

    var input = el.elements[step.id], wrap = $('.field', el), typed = false;
    var phone = f.ddi ? setupPhone(el, step, input, wrap) : null;
    if (!phone) {
      if (state.answers[step.id]) { input.value = state.answers[step.id]; wrap.classList.add('valid'); }
      input.addEventListener('input', function () {
        wrap.classList.remove('invalid');
        wrap.classList.toggle('valid', step.ok(input.value.trim()));
        if (!typed) { typed = true; track('form_field_start', { form_id: FORM_ID, field_name: step.id }); }
      });
    }
    if (step.optional) $('.skip', el).addEventListener('click', function () { complete(step, ''); });
    el.addEventListener('submit', function (e) {
      e.preventDefault();
      var v = phone ? phone.value() : input.value.trim();
      if (!(step.optional && !v) && !step.ok(v)) {
        if (phone) $('.err', el).textContent = phone.error();
        wrap.classList.add('invalid');
        track('form_field_error', { form_id: FORM_ID, field_name: step.id, step_number: state.i + 1 });
        (phone ? phone.first() : input).focus();
        return;
      }
      complete(step, phone ? maskPhone(v) : v);
    });
    setTimeout(function () { (phone ? phone.first() : input).focus(); }, 80);
    return el;
  }

  /* ---------------- Render: etapa de contato (nome + WhatsApp + e-mail opcional) ---------------- */
  function renderContact(step) {
    var el = document.createElement('form');
    el.className = 'step step-input step-contact'; el.noValidate = true;
    el.innerHTML = '<h2>' + step.title + '</h2><p class="hint">' + (step.hint || '') + '</p>' +
      '<div class="field f-nome"><label for="f_nome">Seu nome</label><input id="f_nome" name="nome" type="text" autocomplete="name" placeholder="Seu nome"><div class="err">Informe o seu nome.</div></div>' +
      '<label for="f_whatsapp" style="display:block;font-size:13.5px;font-weight:600;margin-bottom:6px">WhatsApp <span style="font-weight:400;color:var(--muted)">(com DDD)</span></label>' + phoneField(PHONE_STEP) +
      '<div class="field f-email"><label for="f_email">E-mail <span style="font-weight:400;color:var(--muted)">(opcional)</span></label><input id="f_email" name="email" type="email" inputmode="email" autocomplete="email" placeholder="voce@empresa.com.br"><div class="err">E-mail inválido. Corrija ou deixe em branco.</div></div>' +
      '<button class="btn btn-block" type="submit">' + (step.cta || 'Continuar') + ' ' + ARROW + '</button>' +
      '<p class="privacy">Ao continuar, você concorda em receber o contato da ChatClean pelo WhatsApp. <a href="' + C.privacyUrl + '" target="_blank" rel="noopener">Política de Privacidade</a>.</p>';
    var nome = el.elements.nome, email = el.elements.email;
    var fNome = $('.f-nome', el), fEmail = $('.f-email', el), fPhone = $('.field-phone', el);
    var phone = setupPhone(el, PHONE_STEP, el.elements.whatsapp, fPhone);
    if (state.answers.nome) { nome.value = state.answers.nome; fNome.classList.add('valid'); }
    if (state.answers.email) { email.value = state.answers.email; fEmail.classList.add('valid'); }
    var typed = false;
    nome.addEventListener('input', function () {
      fNome.classList.remove('invalid'); fNome.classList.toggle('valid', nome.value.trim().length >= 2);
      if (!typed) { typed = true; track('form_field_start', { form_id: FORM_ID, field_name: 'nome' }); }
    });
    email.addEventListener('input', function () {
      fEmail.classList.remove('invalid'); fEmail.classList.toggle('valid', emailOk(email.value.trim()));
    });
    el.addEventListener('submit', function (e) {
      e.preventDefault();
      var n = nome.value.trim(), w = phone.value(), m = email.value.trim(), bad = null;
      if (n.length < 2) { fNome.classList.add('invalid'); bad = bad || nome; }
      if (!phoneOk(w)) { $('.err', fPhone).textContent = phone.error(); fPhone.classList.add('invalid'); bad = bad || phone.first(); }
      if (m && !emailOk(m)) { fEmail.classList.add('invalid'); bad = bad || email; }
      if (bad) { track('form_field_error', { form_id: FORM_ID, field_name: bad.name, step_number: state.i + 1 }); bad.focus(); return; }
      state.answers.nome = n; state.answers.whatsapp = maskPhone(w); state.answers.email = m.toLowerCase();
      complete(step, 'ok');
    });
    setTimeout(function () { nome.focus(); }, 80);
    return el;
  }

  /* ---------------- Render: etapa de escolha ---------------- */
  function renderQuestion(step) {
    var el = document.createElement('div');
    el.className = 'step';
    var saved = state.answers[step.id];
    el.innerHTML = '<h2>' + step.title + '</h2><p class="hint">' + (step.hint || '') + '</p><div class="opts" role="radiogroup"></div>';
    var box = $('.opts', el);
    step.options.forEach(function (o) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'opt';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(saved === o[0]));
      b.innerHTML = '<span class="mark">' + CHECK + '</span><span>' + o[1] + '</span>';
      b.addEventListener('click', function () {
        box.querySelectorAll('.opt').forEach(function (x) { x.setAttribute('aria-checked', 'false'); });
        b.setAttribute('aria-checked', 'true');
        if (box.dataset.locked) return; // evita toque duplo durante a transição
        box.dataset.locked = '1';
        setTimeout(function () { complete(step, o[0], o[1]); }, 260);
      });
      box.appendChild(b);
    });
    return el;
  }

  /* ---------------- Análise concluída ---------------- */
  function showDone(lead, restored) {
    quiz.classList.add('open'); document.body.classList.add('locked');
    quiz.classList.add('is-done');
    $('#barFill').style.width = '100%';
    $('#sticky').style.display = 'none';
    var first = lead.nome.split(/\s+/)[0];
    first = first.charAt(0).toUpperCase() + first.slice(1);
    var msg = 'Olá! Acabei de preencher o diagnóstico de atendimento no site da ChatClean.\n\n' +
      'Nome: ' + lead.nome + (lead.empresa ? '\nEmpresa: ' + lead.empresa : '');
    var wa = (C.whatsappLink || 'https://wa.me/' + C.whatsappNumber) + '?text=' + encodeURIComponent(msg);

    body.innerHTML = '<div class="step done">' +
      '<div class="check">' + CHECK + '</div>' +
      '<h2>Recebemos suas respostas, ' + escapeHtml(first) + '</h2>' +
      '<p>Nosso time vai entrar em contato com o seu diagnóstico completo.</p>' +
      '<div class="wa-box"><p>Se preferir, você já pode falar com a gente agora pelo WhatsApp.</p>' +
      '<a class="btn btn-block" id="waBtn" href="' + wa + '" target="_blank" rel="noopener">' + WHATS + 'Falar agora no WhatsApp</a></div>' +
      '<p class="protocol">Protocolo ' + escapeHtml(lead.lead_id) + '</p></div>';
    quiz.scrollTop = 0;

    try { history.replaceState(null, '', '#analise-concluida'); } catch (e) {}
    // Pageview virtual: usar como gatilho de page_view da "página de obrigado" no GA4
    track('virtual_page_view', {
      page_path: location.pathname.replace(/(index\.html)?$/, '').replace(/\/?$/, '/') + 'analise-concluida', page_title: 'Análise concluída',
      page_type: 'thank_you', page_restored: restored
    });

    var shownAt = Date.now(), clicks = 0;
    $('#waBtn').addEventListener('click', function () {
      clicks++;
      track('whatsapp_click', {
        event_id: CC.uid('wa'), click_location: 'thank_you', click_count: clicks,
        lead_segmento: lead.segmento, lead_atendentes: lead.atendentes, lead_principal_dor: lead.principal_dor, lead_cargo: lead.cargo,
        time_to_click_seconds: Math.round((Date.now() - shownAt) / 1000)
      });
    });
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  }

  /* ---------------- Retomada na mesma sessão ----------------
     Completo: volta para a tela final sem disparar generate_lead de novo.
     Desqualificado: volta para a tela de encerramento. Parcial: retoma na primeira etapa ainda sem resposta. */
  var savedLead = JSON.parse(CC.sget('sessionStorage', 'cc_lead') || 'null');
  if (savedLead && savedLead.stage === 'complete') {
    state.submitted = true; state.started = true; showDone(savedLead, true);
  } else if (savedLead && savedLead.stage === 'disqualified') {
    state.submitted = true; state.started = true; showDisqualified(savedLead);
  } else if (savedLead) {
    state.partialSent = true;
    state.leadEventId = savedLead.event_id || '';
    STEPS.forEach(function (s) { if (savedLead[s.id]) state.answers[s.id] = savedLead[s.id]; });
    if (savedLead.whatsapp) {
      state.answers.whatsapp = maskPhone(savedLead.whatsapp.replace(/^\+55/, ''));
      state.answers.nome = savedLead.nome || ''; state.answers.email = savedLead.email || '';
      state.answers.contato = 'ok';
    }
    while (state.resume < STEPS.length - 1 && state.answers[STEPS[state.resume].id]) state.resume++;
  }

  /* ---------------- Abandono ---------------- */
  // Ao sair da página (ou mandar a aba para segundo plano) no meio de uma etapa de digitação, grava o que
  // já foi digitado e é válido. Só vale depois do WhatsApp, que é quando a pessoa já concordou com o contato.
  function flushTyping() {
    if (!quiz.classList.contains('open') || state.submitted || !state.answers.whatsapp) return;
    var step = STEPS[state.i], input = $('.step-input input', body);
    if (!step || step.type !== 'input' || !input) return;
    var v = input.value.trim();
    if (!v || v === state.answers[step.id] || !step.ok(v)) return;
    state.answers[step.id] = v;
    saveLead('partial', step.id + '_digitando');
  }
  window.addEventListener('pagehide', flushTyping);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') flushTyping(); });

  var abandonSent = false;
  window.addEventListener('pagehide', function () {
    if (!state.started || state.submitted || abandonSent) return;
    abandonSent = true;
    track('form_abandon', {
      form_id: FORM_ID, step_number: state.i + 1, step_name: STEPS[state.i].id,
      lead_stage: state.partialSent ? 'partial' : 'none',
      form_time_seconds: Math.round((Date.now() - state.formStart) / 1000)
    });
  });

  /* ---------------- Scroll ---------------- */
  var marks = [25, 50, 75, 90], fired = {};
  window.addEventListener('scroll', function () {
    var h = document.documentElement.scrollHeight - window.innerHeight;
    var pct = h > 0 ? window.scrollY / h * 100 : 100;
    marks.forEach(function (m) {
      if (pct >= m && !fired[m]) { fired[m] = true; track('scroll_depth', { scroll_percent: m }); }
    });
    if (!state.submitted) $('#sticky').classList.toggle('show', window.scrollY > 420);
  }, { passive: true });

  /* ---------------- Cards: entrada, brilho do cursor e carrossel (mobile) ---------------- */
  (function () {
    var rail = $('#cards'), nav = $('#cardsNav'), dotsBox = $('#cardsDots');
    var cards = [].slice.call(rail.children), dots = [], active = 0;
    var prev = $('[data-dir="-1"]', nav), next = $('[data-dir="1"]', nav);
    var calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // Entrada: os cards (e as mini-cenas) só começam quando a seção aparece
    rail.classList.add('js-reveal');
    if ('IntersectionObserver' in window) {
      var io = new IntersectionObserver(function (es) {
        if (es[0].isIntersecting) { rail.classList.add('is-in'); io.disconnect(); }
      }, { threshold: .2 });
      io.observe(rail);
    } else rail.classList.add('is-in');

    cards.forEach(function (c, i) {
      c.style.setProperty('--i', i);
      c.addEventListener('pointermove', function (e) {
        var r = c.getBoundingClientRect();
        c.style.setProperty('--mx', (e.clientX - r.left) + 'px');
        c.style.setProperty('--my', (e.clientY - r.top) + 'px');
      });
      var d = document.createElement('button');
      d.type = 'button'; d.className = 'dot';
      d.setAttribute('aria-label', 'Ir para o card ' + (i + 1) + ' de ' + cards.length);
      d.innerHTML = '<span></span>';
      d.addEventListener('click', function () { goTo(i, 'dot'); });
      dotsBox.appendChild(d); dots.push(d);
    });

    function isCarousel() { return rail.scrollWidth > rail.clientWidth + 4; }
    function goTo(i, method) {
      i = Math.max(0, Math.min(cards.length - 1, i));
      var c = cards[i];
      rail.scrollTo({ left: c.offsetLeft - (rail.clientWidth - c.offsetWidth) / 2, behavior: calm ? 'auto' : 'smooth' });
      if (method) track('cards_carousel', { card_index: i + 1, nav_method: method });
    }
    function sync() {
      var mid = rail.scrollLeft + rail.clientWidth / 2, best = 0, dist = Infinity;
      cards.forEach(function (c, i) {
        var d = Math.abs(c.offsetLeft + c.offsetWidth / 2 - mid);
        if (d < dist) { dist = d; best = i; }
      });
      active = best;
      dots.forEach(function (d, i) { d.setAttribute('aria-current', String(i === best)); });
      prev.disabled = best === 0; next.disabled = best === cards.length - 1;
    }
    var ticking = false;
    rail.addEventListener('scroll', function () {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(function () { ticking = false; sync(); });
    }, { passive: true });
    window.addEventListener('resize', sync);
    prev.addEventListener('click', function () { goTo(active - 1, 'arrow'); });
    next.addEventListener('click', function () { goTo(active + 1, 'arrow'); });
    sync();

    // Arraste com o mouse (no toque o próprio navegador já arrasta)
    var drag = null;
    rail.addEventListener('pointerdown', function (e) {
      if (e.pointerType !== 'mouse' || e.button !== 0 || !isCarousel()) return;
      drag = { x: e.clientX, left: rail.scrollLeft };
      rail.classList.add('dragging');
      rail.setPointerCapture(e.pointerId);
    });
    rail.addEventListener('pointermove', function (e) {
      if (drag) rail.scrollLeft = drag.left - (e.clientX - drag.x);
    });
    function endDrag() {
      if (!drag) return;
      drag = null; sync(); goTo(active);
      setTimeout(function () { rail.classList.remove('dragging'); }, 350); // religa o snap depois de assentar
    }
    rail.addEventListener('pointerup', endDrag);
    rail.addEventListener('pointercancel', endDrag);
  })();

  /* ---------------- Vídeo ---------------- */
  var vBox = $('#video'), facade = $('#videoFacade'), vFired = {};
  if (C.video.type === 'youtube' && C.video.id) {
    facade.style.setProperty('--thumb', 'url(https://i.ytimg.com/vi/' + C.video.id + '/hqdefault.jpg)');
  }
  function vTrack(name, extra) {
    track(name, Object.assign({ video_provider: C.video.id ? C.video.type : 'placeholder', video_id: C.video.id || '' }, extra || {}));
  }
  function vProgress(cur, dur) {
    if (!dur) return;
    [25, 50, 75].forEach(function (m) {
      if (cur / dur * 100 >= m && !vFired[m]) { vFired[m] = true; vTrack('video_progress', { video_percent: m, video_current_time: Math.round(cur), video_duration: Math.round(dur) }); }
    });
  }
  facade.addEventListener('click', function () {
    if (!C.video.id) { vTrack('video_start'); return; }
    facade.remove();
    if (C.video.type === 'mp4') {
      var v = document.createElement('video');
      v.src = C.video.id; v.controls = true; v.playsInline = true; v.autoplay = true;
      vBox.appendChild(v);
      v.addEventListener('play', function () { if (!vFired.start) { vFired.start = true; vTrack('video_start', { video_duration: Math.round(v.duration || 0) }); } });
      v.addEventListener('timeupdate', function () { vProgress(v.currentTime, v.duration); });
      v.addEventListener('pause', function () { if (!v.ended) vTrack('video_pause', { video_current_time: Math.round(v.currentTime) }); });
      v.addEventListener('ended', function () { vTrack('video_complete', { video_duration: Math.round(v.duration) }); });
      return;
    }
    var holder = document.createElement('div'); holder.id = 'ytPlayer'; vBox.appendChild(holder);
    var start = function () {
      var timer;
      new YT.Player('ytPlayer', {
        videoId: C.video.id, host: 'https://www.youtube-nocookie.com',
        playerVars: { autoplay: 1, rel: 0, playsinline: 1, modestbranding: 1 },
        events: { onStateChange: function (e) {
          var p = e.target;
          if (e.data === 1) {
            if (!vFired.start) { vFired.start = true; vTrack('video_start', { video_duration: Math.round(p.getDuration()) }); }
            clearInterval(timer);
            timer = setInterval(function () { vProgress(p.getCurrentTime(), p.getDuration()); }, 1000);
          } else { clearInterval(timer); }
          if (e.data === 2) vTrack('video_pause', { video_current_time: Math.round(p.getCurrentTime()) });
          if (e.data === 0) vTrack('video_complete', { video_duration: Math.round(p.getDuration()) });
        } }
      });
    };
    if (window.YT && YT.Player) return start();
    window.onYouTubeIframeAPIReady = start;
    var s = document.createElement('script'); s.src = 'https://www.youtube.com/iframe_api'; document.head.appendChild(s);
  });
})();
