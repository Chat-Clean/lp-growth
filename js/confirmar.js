/* =====================================================================
   PÁGINA "CONFIRME SEU WHATSAPP" (confirmar/index.html), funil chatclean_lp_redirect
   ---------------------------------------------------------------------
   Pedido da Growth (16/12/2026): o anúncio leva a esta página, que pega só o número e abre o WhatsApp
   oficial da ChatClean com uma mensagem pronta. Lá a IA da ChatClean faz a triagem (4 perguntas) e,
   qualificado, o lead vai ao webhook da Growth, que distribui entre os vendedores.

   - O número é gravado em lp_forms_leads (lp_forms_salvar_lead, funil chatclean_lp_redirect, etapa "numero").
     A IA reconhece a origem por ele. Se a pessoa não chamar em 10 minutos, a lp-forms-crm manda o template
     de recepção pelo canal oficial.
   - A mensagem pronta começa com MARCA: é a reserva da IA quando o número digitado não é o do WhatsApp.
   - Eventos no dataLayer (GTM): form_start, form_field_error, lead_numero_confirmado (com event_id e
     user_data para a Correspondência Avançada) e whatsapp_click. Não dispara generate_lead: a conversão
     deste funil é configurada à parte no GTM.
   ===================================================================== */
(function () {
  var CC = window.CC, C = CC.cfg, track = CC.track;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var FORM_ID = 'confirmar_numero';
  var MARCA = 'Confirmei meu número';

  $('#privacyLink').href = C.privacyUrl;

  var form = $('#form'), card = $('#card'), wrap = $('#fPhone'), input = $('#f_whatsapp');
  var tipBox = $('.tip', wrap), ghost = $('.ghost', wrap), errBox = $('.err', wrap);

  /* ---------------- WhatsApp: mesma regra da LP, (DDD) 9XXXX-XXXX ---------------- */
  var DDDS = ('11 12 13 14 15 16 17 18 19 21 22 24 27 28 31 32 33 34 35 37 38 41 42 43 44 45 46 47 48 49 ' +
              '51 53 54 55 61 62 63 64 65 66 67 68 69 71 73 74 75 77 79 81 82 83 84 85 86 87 88 89 ' +
              '91 92 93 94 95 96 97 98 99').split(' ');
  var MASK = '(__) _____-____';
  function digits(v) { return String(v || '').replace(/\D/g, '').slice(0, 11); }
  function phoneOk(v) { var d = digits(v); return d.length === 11 && DDDS.indexOf(d.slice(0, 2)) > -1 && d[2] === '9'; }
  function mask(v) {
    var d = digits(v);
    if (!d) return '';
    if (d.length <= 2) return '(' + d;
    if (d.length <= 7) return '(' + d.slice(0, 2) + ') ' + d.slice(2);
    return '(' + d.slice(0, 2) + ') ' + d.slice(2, 7) + '-' + d.slice(7);
  }
  function drawMask() {
    var v = input.value;
    ghost.innerHTML = '<span class="t">' + v + '</span>' + MASK.slice(v.length);
    wrap.classList.toggle('masking', document.activeElement === input || !!v);
  }
  function setTip(t) { tipBox.textContent = t; wrap.classList.toggle('has-tip', !!t); }

  var started = false, prev = '', t0 = Date.now();
  input.addEventListener('focus', function () {
    drawMask();
    if (!started) { started = true; t0 = Date.now(); track('form_start', { form_id: FORM_ID, cta_location: 'confirmar' }); }
  });
  input.addEventListener('blur', drawMask);
  input.addEventListener('input', function () {
    var d = input.value.replace(/\D/g, '').replace(/^0+/, ''), tip = '';
    if (d.length - prev.length > 1 && d.length > 11 && d.slice(0, 2) === '55') d = d.slice(2); // colou com o 55
    if (d.length >= 3 && d[2] !== '9' && d.slice(0, 2) === '55') {
      d = d.slice(2);
      tip = 'O +55 já está incluído, não precisa digitar. Continue pelo DDD.';
    }
    if (d.length >= 3 && d[2] !== '9') {
      d = d.slice(0, 2) + d.slice(2).replace(/^[^9]+/, '');
      tip = 'Depois do DDD, o celular começa com 9. Não precisa repetir o DDD.';
    }
    d = d.slice(0, 11);
    input.value = mask(d); prev = d; drawMask();
    if (tip) setTip(tip); else if (d.length < 3 || d.length === 11) setTip('');
    wrap.classList.remove('invalid');
    wrap.classList.toggle('valid', phoneOk(d));
  });
  drawMask();

  /* ---------------- Envio ---------------- */
  function waLink() {
    var msg = MARCA + ' na página da ChatClean e quero receber o diagnóstico do meu atendimento.';
    return (C.whatsappLink || 'https://wa.me/' + C.whatsappNumber) + '?text=' + encodeURIComponent(msg);
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var d = digits(input.value);
    if (!phoneOk(d)) {
      errBox.textContent = d.length >= 2 && DDDS.indexOf(d.slice(0, 2)) < 0
        ? 'DDD inválido. Confira o DDD da sua cidade.'
        : 'Informe DDD + celular com 9 dígitos. Ex.: (11) 91234-5678';
      wrap.classList.add('invalid');
      track('form_field_error', { form_id: FORM_ID, field_name: 'whatsapp', step_number: 1 });
      input.focus();
      return;
    }

    var meta = CC.metaIds(), eventId = CC.uid('lead');
    var lead = {
      lead_id: CC.leadId, stage: 'partial', last_step: 'numero', steps_total: 1,
      event_id: eventId, visitor_id: CC.visitorId, funnel: C.funnel,
      whatsapp: '+55' + d, attribution: CC.attr.session, first_touch: CC.attr.first,
      fbp: meta.fbp, fbc: meta.fbc, page_url: location.href, user_agent: navigator.userAgent
    };
    // keepalive: o envio termina mesmo com o navegador já indo para o WhatsApp
    if (C.supabaseUrl && C.supabaseAnonKey) {
      fetch(C.supabaseUrl.replace(/\/+$/, '') + '/rest/v1/rpc/lp_forms_salvar_lead', {
        method: 'POST', keepalive: true,
        headers: { 'Content-Type': 'application/json', apikey: C.supabaseAnonKey, Authorization: 'Bearer ' + C.supabaseAnonKey },
        body: JSON.stringify({ p_lead: lead })
      }).then(function (r) {
        track('lead_delivery', { delivery_target: 'supabase', lead_stage: 'numero', delivery_status: r.ok ? 'success' : 'http_' + r.status });
      }).catch(function () {
        track('lead_delivery', { delivery_target: 'supabase', lead_stage: 'numero', delivery_status: 'network_error' });
      });
    }

    track('lead_numero_confirmado', {
      form_id: FORM_ID, event_id: eventId, lead_stage: 'numero',
      form_time_seconds: Math.round((Date.now() - t0) / 1000), fbp: meta.fbp, fbc: meta.fbc,
      user_data: { phone_number: '+55' + d, address: { country: 'BR' } }
    });
    track('whatsapp_click', { event_id: CC.uid('wa'), click_location: 'confirmar', click_count: 1 });

    var wa = waLink();
    $('#waAgain').href = wa;
    card.classList.add('is-sent');
    // Pequena pausa para o GTM e o Tintim registrarem antes de sair da página
    setTimeout(function () { window.location.href = wa; }, 350);
  });

  $('#waAgain').addEventListener('click', function () {
    track('whatsapp_click', { event_id: CC.uid('wa'), click_location: 'confirmar_reabrir' });
  });
})();
