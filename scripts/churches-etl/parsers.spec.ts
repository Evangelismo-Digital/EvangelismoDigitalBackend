import { describe, expect, it } from 'vitest'
import { parseIpbHtml } from './parsers/ipb-parser'
import { parseCbnGridJs, parseCbnStatesXml } from './parsers/cbn-parser'
import { parseUiecbCongregations } from './parsers/uiecb-parser'
import { parseCieadespelDetailHtml, stateNameToUf } from './parsers/cieadespel-parser'
import { parseHolinessPageHtml } from './parsers/holiness-parser'
import { parseAdBelemAddress, parseAdBelemArchiveHtml, parseAdBelemMaxPage } from './parsers/ad-belem-parser'

const IPB_FIXTURE_HTML = `
<input class='back_btn' type='button' value=''><html><body>
<div style='font-family: Helvetica, Arial; background-color: rgba(0,0,0,0.05);'>
  <div style='padding: 15px;'>
    <big><b>Campo Missionário de Orleans-SC</b></big><br>
    <b>Presbitério Litorâneo Sul Catarinense - PLSC</b><br><br>
    Rua São Francisco, n. 61, Sala 2 - Barro Vermelho - Orleans/SC<br>
    CEP: 88870-000<br>
    <small><br></small>
    Tel: <a href='tel:'></a><br>
    Email: <a href='mailto:presbiterianaorleans@gmail.com'>presbiterianaorleans@gmail.com</a><br>
  </div>
  <div style='background-color: rgba(0,0,0,0.05); padding: 15px;'>
    <b><small>Rev. Rodrigo Aparecido Celestino de Campos</b><br><br>
    Tel: <a href='tel:14 99712-0143 '>14 99712-0143 </a>  <br>
    Cel: <a href='tel:(14) 9.9712-0143'>(14) 9.9712-0143</a>  <br>
    Email: <a href='mailto:teitac@msn.com '>teitac@msn.com </a></small>
  </div>
</div><br>
<div style='font-family: Helvetica, Arial; background-color: rgba(0,0,0,0.05);'>
  <div style='padding: 15px;'>
    <big><b>1ª Igreja Presbiteriana de Barretos</b></big><br>
    <b>Presbitério Barretos - PBTS</b><br><br>
    Alameda das Margaridas, 133 - Centro - Vila do Incra - Porto Acre/AC<br>
    CEP: 69.927-000<br>
    <small><br></small>
    Tel: <a href='tel:(17) 3322-2729'>(17) 3322-2729</a><br>
    Email: <a href='mailto:primeiraipbbarretos@gmail.com'>primeiraipbbarretos@gmail.com</a><br>
    Website: <a href='http://ipbarretos.com.br' target='_blank'>ipbarretos.com.br</a><br>
  </div>
</div>
</body></html>
`

const CBN_STATES_XML = `<?xml version="1.0" encoding="ISO-8859-1"?>
<r>
  <d v="0">ND - Não Declarado</d>
  <d v="33">AC - Acre</d>
  <d v="26">SP - São Paulo</d>
  <d v="99">AR - Argentina</d>
  <d v="98">PY - Paraguai</d>
</r>`

const CBN_GRID_JS = `
data_953157 = [{'field1036494':d.c_953157.gridButton('noise', 1),'field953148':'2270 - Igreja Batista Nacional Nova Aliança/ Acre','field953149':'Rua Jose de Araujo, 183','field1040395':'CHICO MENDES','field953150':'RIO BRANCO','field953151':'69902-696','field953152':'(68) 3223-3623','field953153':'prgiocondo.ac@gmail.com','field953154':'','field1036498':'2270','field1040391':'33','field1040392':'4363','field1040393':'2125',row:0},{'field1036494':d.c_953157.gridButton('noise', 2),'field953148':'1806 - Igreja Batista Smirna/Maua 1806','field953149':'Av Luiz Marcolino,, 220','field1040395':'JARDIM ZAIRA','field953150':'MAUA','field953151':'09320-680','field953152':'(11) 98725-6345','field953153':'michellymoreira@icloud.com','field953154':'www.ibf.com.br','field1036498':'1806','field1040391':'26','field1040392':'339','field1040393':'436',row:1}];
d.c_953157.setTotalRows(213);
d.c_953157.isLastPage = false;
d.c_953157.gridPage = 1;
`

describe('IPB HTML parser', () => {
  it('extracts institutional fields from the first inner div, ignores pastor PII, and parses multi-dash addresses', () => {
    const rows = parseIpbHtml(IPB_FIXTURE_HTML, '1')

    expect(rows).toHaveLength(2)

    expect(rows[0]).toMatchObject({
      denomination: 'IPB',
      rawName: 'Campo Missionário de Orleans-SC',
      rawStreetAndNumber: 'Rua São Francisco, n. 61, Sala 2',
      rawNeighborhood: 'Barro Vermelho',
      rawCity: 'Orleans',
      rawState: 'SC',
      rawCep: '88870-000',
      // Must NOT leak pastor phone/email from the second inner div
      rawPhone: '',
      rawEmail: 'presbiterianaorleans@gmail.com',
      rawWebsite: '',
    })
    expect(rows[0].sourceId).toMatch(/^[0-9a-f]{16}$/)

    expect(rows[1]).toMatchObject({
      rawName: '1ª Igreja Presbiteriana de Barretos',
      rawStreetAndNumber: 'Alameda das Margaridas, 133',
      rawNeighborhood: 'Centro - Vila do Incra',
      rawCity: 'Porto Acre',
      rawState: 'AC',
      rawPhone: '(17) 3322-2729',
      rawWebsite: 'http://ipbarretos.com.br',
    })
  })
})

describe('CBN XML & JS grid parsers', () => {
  it('filters CBN states XML to the 27 Brazilian UFs only', () => {
    const states = parseCbnStatesXml(CBN_STATES_XML)

    expect(states).toEqual([
      { id: '33', uf: 'AC', label: 'AC - Acre' },
      { id: '26', uf: 'SP', label: 'SP - São Paulo' },
    ])
  })

  it('extracts CBN grid rows with IG_ID at the end of each object, strips IG_ID prefix/suffix, and reads pagination flags', () => {
    const page = parseCbnGridJs(CBN_GRID_JS, 'AC')

    expect(page.totalRows).toBe(213)
    expect(page.isLastPage).toBe(false)
    expect(page.rows).toHaveLength(2)

    expect(page.rows[0]).toMatchObject({
      denomination: 'CBN',
      sourceId: '2270',
      rawName: 'Igreja Batista Nacional Nova Aliança/ Acre',
      rawStreetAndNumber: 'Rua Jose de Araujo, 183',
      rawNeighborhood: 'CHICO MENDES',
      rawCity: 'RIO BRANCO',
      rawState: 'AC',
      rawCep: '69902-696',
      rawPhone: '(68) 3223-3623',
      rawEmail: 'prgiocondo.ac@gmail.com',
      rawWebsite: '',
    })

    expect(page.rows[1]).toMatchObject({
      sourceId: '1806',
      rawName: 'Igreja Batista Smirna/Maua',
      rawStreetAndNumber: 'Av Luiz Marcolino,, 220',
      rawWebsite: 'www.ibf.com.br',
    })
  })
})

const UIECB_API_FIXTURE = [
  {
    id: 442870,
    name: '1ª IEC da Avenida Brasil',
    leadership: 'Pr. Fulano de Tal (PII)',
    phone: '(21) 3333-4444',
    site: 'https://iecb.org.br',
    email: 'contato@iecb.org.br',
    address: 'Avenida Brasil, 30.951 - Padre Miguel',
    city: 'Rio de Janeiro',
    state: 'RJ',
    zipcode: '21.720-001',
  },
  {
    id: 442958,
    name: 'IEC Acre 2ª (Rio Branco)',
    leadership: null,
    phone: null,
    site: null,
    email: null,
    address: 'Rua Manaus, 550 - Bairro Geraldo Fleming',
    city: 'Rio Branco',
    state: 'AC',
    zipcode: '69.918-862',
  },
  {
    id: 443285,
    name: 'IMC Ágape',
    leadership: null,
    phone: null,
    site: null,
    email: null,
    address: 'Estrada Angra Getulândia, 214 – Japuiba',
    city: 'Angra dos Reis',
    state: 'RJ',
    zipcode: '23.900-000',
  },
]

const CIEADESPEL_SIMPLE_HTML = `
<article class="wd-single">
  <h1 class="wd-single__title">AD APUCARANA - PR</h1>
  <dl class="wd-single__fields">
    <dt>Responsável</dt><dd>Pr. PAULO SERGIO DENOBI</dd>
    <dt>Endereço</dt><dd>Rua Adao Fabene 1800</dd>
    <dt>Complemento</dt><dd>Vila Regina</dd>
    <dt>Cidade</dt><dd>Apucarana</dd>
    <dt>CEP</dt><dd>86801-320</dd>
  </dl>
  <div class="wd-single__taxonomies"><span class="wd-badge">Paraná</span></div>
</article>
`

const CIEADESPEL_REAL_COMPLEMENT_HTML = `
<article class="wd-single">
  <h1 class="wd-single__title">Assembleia de Deus JARAGUA DO SUL &#8211; SC</h1>
  <dl class="wd-single__fields">
    <dt>Responsável</dt><dd>Pr. AROLDO LOPES CONQUISTA</dd>
    <dt>Endereço</dt><dd>Rua Joaquim Francisco de Paulo, 601 - Bairro Chico de Paulo</dd>
    <dt>Complemento</dt><dd>Piso 2</dd>
    <dt>Cidade</dt><dd>Jaraguá do Sul</dd>
    <dt>CEP</dt><dd>89254-715</dd>
  </dl>
  <div class="wd-single__taxonomies"><span class="wd-badge">Santa Catarina</span></div>
</article>
`

const CIEADESPEL_NOMINATIM_HTML = `
<article class="wd-single">
  <h1 class="wd-single__title">Assembleia de Deus - ABC BATISTINI - SP</h1>
  <dl class="wd-single__fields">
    <dt>Responsável</dt><dd>Pr. Agamenon Barbosa Castro</dd>
    <dt>Endereço</dt><dd>Rua Sante Battistini, 536, Vila Nova Batistini, Batistini, Região Imediata de São Paulo, Região Sudeste</dd>
    <dt>Cidade</dt><dd>São Bernardo do Campo</dd>
    <dt>CEP</dt><dd>09842-030</dd>
  </dl>
  <div class="wd-single__taxonomies"><span class="wd-badge">São Paulo</span></div>
</article>
`

describe('UIECB JSON API parser', () => {
  it('extracts UIECB fields, splits street/neighborhood on ASCII dash and en-dash, strips Bairro prefix, and excludes leadership PII', () => {
    const rows = parseUiecbCongregations(UIECB_API_FIXTURE)

    expect(rows).toHaveLength(3)
    expect(rows[0]).toMatchObject({
      denomination: 'UIECB',
      sourceId: '442870',
      rawName: '1ª IEC da Avenida Brasil',
      rawStreetAndNumber: 'Avenida Brasil, 30.951',
      rawNeighborhood: 'Padre Miguel',
      rawCity: 'Rio de Janeiro',
      rawState: 'RJ',
      rawCep: '21.720-001',
      rawPhone: '(21) 3333-4444',
      rawEmail: 'contato@iecb.org.br',
      rawWebsite: 'https://iecb.org.br',
    })
    expect(JSON.stringify(rows[0])).not.toContain('Fulano')

    expect(rows[1]).toMatchObject({
      sourceId: '442958',
      rawStreetAndNumber: 'Rua Manaus, 550',
      rawNeighborhood: 'Geraldo Fleming',
      rawState: 'AC',
    })

    expect(rows[2]).toMatchObject({
      sourceId: '443285',
      rawStreetAndNumber: 'Estrada Angra Getulândia, 214',
      rawNeighborhood: 'Japuiba',
    })
  })
})

describe('CIEADESPEL HTML parser', () => {
  it('maps full Portuguese state names to 2-letter UFs', () => {
    expect(stateNameToUf('Paraná')).toBe('PR')
    expect(stateNameToUf('São Paulo')).toBe('SP')
    expect(stateNameToUf('Santa Catarina')).toBe('SC')
    expect(stateNameToUf('Distrito Federal')).toBe('DF')
  })

  it('parses detail HTML, strips trailing - UF and Responsável PII, and handles Complemento-as-bairro, real Complemento, and Nominatim pastes', () => {
    const simple = parseCieadespelDetailHtml(CIEADESPEL_SIMPLE_HTML, 'ad-apucarana-pr')
    expect(simple).toMatchObject({
      denomination: 'CIEADESPEL',
      sourceId: 'ad-apucarana-pr',
      rawName: 'AD APUCARANA',
      rawStreetAndNumber: 'Rua Adao Fabene 1800',
      rawNeighborhood: 'Vila Regina',
      rawCity: 'Apucarana',
      rawState: 'PR',
      rawCep: '86801-320',
    })
    expect(JSON.stringify(simple)).not.toContain('DENOBI')

    const realComp = parseCieadespelDetailHtml(CIEADESPEL_REAL_COMPLEMENT_HTML, 'assembleia-de-deus-jaragua-do-sul-sc')
    expect(realComp).toMatchObject({
      rawName: 'Assembleia de Deus JARAGUA DO SUL',
      rawStreetAndNumber: 'Rua Joaquim Francisco de Paulo, 601',
      rawNeighborhood: 'Chico de Paulo',
      rawCity: 'Jaraguá do Sul',
      rawState: 'SC',
    })
    expect(JSON.stringify(realComp)).not.toContain('AROLDO')

    const nominatim = parseCieadespelDetailHtml(CIEADESPEL_NOMINATIM_HTML, 'assembleia-de-deus-abc-batistini-sp')
    expect(nominatim).toMatchObject({
      rawName: 'Assembleia de Deus - ABC BATISTINI',
      rawStreetAndNumber: 'Rua Sante Battistini, 536',
      rawNeighborhood: 'Vila Nova Batistini',
      rawCity: 'São Bernardo do Campo',
      rawState: 'SP',
      rawCep: '09842-030',
    })
  })
})

const HOLINESS_PAGE_HTML_FIXTURE = `
<nav><ul><li>Amazonas</li><li>Rio de Janeiro</li><li>São Paulo Capital</li><li>Japão</li></ul></nav>
<h4>Amazonas</h4>
<h3><strong>Igreja Evangélica Holiness Manaus</strong></h3>
<p>Rua Major Gabriel, 2176, Adrianópolis, Manaus, AM<br />CEP 69057-038<br />Tel: 92 98822-1213<br />email: manaus@holiness.org.br</p>
<p><a href="https://www.facebook.com/holiness.manaus/" target="_blank" rel="noopener">Facebook</a><br /><a href="http://holinessmanaus.wix.com/home" target="_blank" rel="noopener">Site</a></p>

<h4>Rio de Janeiro</h4>
<h3><strong>Campo Missionário Niterói</strong></h3>
<p>As reuniões estão sendo feitas aos domingos às 10h na Escola Genebra (Rua Tamoios, 31, bairro São Francisco) <br />CEP 24360-380<br />Correspondências devem ser enviadas para Rua Mariz e Barros, 58, apto 802, Icaraí, CEP 24220-121<br />Tel: 41-99514-7360 / 41-99122-3401</p>

<h4>São Paulo Capital</h4>
<h3><strong>Igreja Evangélica Holiness Jundiaí</strong></h3>
<p>R. Dr. Felipe Elías, 262 &#8211; Cidade Luíza, Jundiaí &#8211; SP, 1<br />CEP 3214-140<br />Culto: Sábado às 19h<br /><a href="https://linktr.ee/holinessjundiai" target="_blank" rel="noopener">Holiness Jundiaí | Linktree</a></p>

<h3><strong>Igreja Evangélica Holiness Campinas</strong></h3>
<p>Rua Artur Paioli, 31, N. Sra. Auxiliadora<br />CEP 13075-570<br />Tel: (19) 3241-1234</p>
<p><a href="https://www.facebook.com/iehcampinas/" target="_blank" rel="noopener">Facebook</a></p>

<h4>Japão</h4>
<h3><strong>Igreja Evangélica Holiness Hadano</strong></h3>
<p>Kanagawa-ken / Hadano-shi,, Kawaramachi 2-56, Japan,<br />CEP T 257-1304<br /><a href="https://www.youtube.com/channel/UCIk_wMiv89H5Bq95uGJgcMg" target="_blank" rel="noopener">Youtube</a><br />email: hadano@holiness.org.br</p>
`

describe('Holiness WP REST HTML parser', () => {
  it('excludes Japan tab, extracts meeting address in Niterói, fixes split Jundiaí CEP, derives missing city/UF, and prioritizes Site/Linktree over Facebook', () => {
    const rows = parseHolinessPageHtml(HOLINESS_PAGE_HTML_FIXTURE)

    // 4 Brazil records; Japan record strictly excluded
    expect(rows).toHaveLength(4)
    expect(rows.some((r) => r.rawName.includes('Hadano'))).toBe(false)

    // Manaus: standard + Site preferred over Facebook
    expect(rows[0]).toMatchObject({
      denomination: 'HOLINESS',
      rawName: 'Igreja Evangélica Holiness Manaus',
      rawStreetAndNumber: 'Rua Major Gabriel, 2176',
      rawNeighborhood: 'Adrianópolis',
      rawCity: 'Manaus',
      rawState: 'AM',
      rawCep: '69057-038',
      rawPhone: '92 98822-1213',
      rawEmail: 'manaus@holiness.org.br',
      rawWebsite: 'http://holinessmanaus.wix.com/home',
    })

    // Niterói: meeting address extracted, correspondence apartment ignored
    expect(rows[1]).toMatchObject({
      rawName: 'Campo Missionário Niterói',
      rawStreetAndNumber: 'Rua Tamoios, 31',
      rawNeighborhood: 'São Francisco',
      rawCity: 'Niterói',
      rawState: 'RJ',
      rawCep: '24360-380',
      rawPhone: '41-99514-7360',
    })
    expect(rows[1].rawStreetAndNumber).not.toContain('Mariz')

    // Jundiaí: split CEP reconstructed from ", 1" + "CEP 3214-140" -> "13214-140"
    expect(rows[2]).toMatchObject({
      rawName: 'Igreja Evangélica Holiness Jundiaí',
      rawStreetAndNumber: 'R. Dr. Felipe Elías, 262',
      rawNeighborhood: 'Cidade Luíza',
      rawCity: 'Jundiaí',
      rawState: 'SP',
      rawCep: '13214-140',
      rawWebsite: 'https://linktr.ee/holinessjundiai',
    })

    // Campinas: missing city/UF derived from title + tab, Facebook used as fallback website
    expect(rows[3]).toMatchObject({
      rawName: 'Igreja Evangélica Holiness Campinas',
      rawStreetAndNumber: 'Rua Artur Paioli, 31',
      rawNeighborhood: 'N. Sra. Auxiliadora',
      rawCity: 'Campinas',
      rawState: 'SP',
      rawCep: '13075-570',
      rawWebsite: 'https://www.facebook.com/iehcampinas/',
    })
  })
})

const AD_BELEM_ARCHIVE_HTML_FIXTURE = `
<main>
<article id="post-2902" class="post-2902 ctc_location type-ctc_location status-publish">
  <header class="entry-header-index">
    <h2 class="entry-title-index"><a href="https://ad.org.br/locations/1-belem/" rel="bookmark">SETOR 1 &#8211; BELEM</a></h2>
    <div class="entry-meta-index">
      <span class="wise-ctc-meta ctc-address">Rua Dr. Fomm, 140 - BelenzinhoSão Paulo - SP, 03163-030</span><br>
      <span class="wise-ctc-meta ctc-phone">(11)2796-9122</span>
      <span class="wise-ctc-meta ctc-message"><a href="mailto:secretaria@ad.org.br">secretaria@ad.org.br</a></span>
    </div>
  </header>
</article>
<article id="post-220" class="post-220 ctc_location type-ctc_location status-publish">
  <header class="entry-header-index">
    <h2 class="entry-title-index"><a href="https://ad.org.br/locations/wise-church-main-location/" rel="bookmark">SETOR 5 &#8211; OSASCO</a></h2>
    <div class="entry-meta-index">
      <span class="wise-ctc-meta ctc-address">R. Alice Manholer Piteri, 307 - Centro Osasco - SP, 06018-160</span><br>
    </div>
  </header>
</article>
<article id="post-3020" class="post-3020 ctc_location type-ctc_location status-publish">
  <header class="entry-header-index">
    <h2 class="entry-title-index"><a href="https://ad.org.br/locations/setor-123-igarata/" rel="bookmark">SETOR 123 &#8211; IGARATÁ</a></h2>
    <div class="entry-meta-index">
      <span class="wise-ctc-meta ctc-address">Av. Benedito Rodrigues de Freitas, 384 - Centro
Igaratá - SP
12350-000</span><br>
    </div>
  </header>
</article>
<article id="post-3010" class="post-3010 ctc_location type-ctc_location status-publish">
  <header class="entry-header-index">
    <h2 class="entry-title-index"><a href="https://ad.org.br/locations/setor-113-vila-fatima/" rel="bookmark">SETOR 113 VILA FÁTIMA</a></h2>
    <div class="entry-meta-index">
      <span class="wise-ctc-meta ctc-address">Rua das Flores, 50 - Vila Dom Pedro IISão Paulo - SP, CEP: 04266-000</span><br>
    </div>
  </header>
</article>
<article id="post-2960" class="post-2960 ctc_location type-ctc_location status-publish">
  <header class="entry-header-index">
    <h2 class="entry-title-index"><a href="https://ad.org.br/locations/setor-46-embu-guacu/" rel="bookmark">SETOR 46 &#8211; EMBU &#8211; GUAÇU</a></h2>
    <div class="entry-meta-index">
      <span class="wise-ctc-meta ctc-address">Rua Boa Vista, 99 - Vila Sao Silvestre (Zona Leste)São Paulo - SP, 08111-110</span><br>
    </div>
  </header>
</article>
<nav class="navigation paging-navigation">
  <ul class="page-numbers">
    <li><span aria-current="page" class="page-numbers current">1</span></li>
    <li><a class="page-numbers" href="https://ad.org.br/locations/page/2/">2</a></li>
    <li><a class="page-numbers" href="https://ad.org.br/locations/page/10/">10</a></li>
  </ul>
</nav>
</main>
<footer>
  <a href="https://maps.google.com/?ll=-23.545515,-46.596196">Templo Sede Footer</a>
</footer>
`

describe('AD Belém archive HTML parser', () => {
  it('extracts all ctc_location cards with uniform names, split glued/multiline addresses, optional contact info, and max page', () => {
    expect(parseAdBelemMaxPage(AD_BELEM_ARCHIVE_HTML_FIXTURE)).toBe(10)

    const rows = parseAdBelemArchiveHtml(AD_BELEM_ARCHIVE_HTML_FIXTURE)
    expect(rows).toHaveLength(5)

    // Setor 1: uniform name with accent fix, glued BelenzinhoSão Paulo split, phone + email
    expect(rows[0]).toMatchObject({
      denomination: 'AD BELÉM',
      sourceId: 'post-2902',
      sourceUrl: 'https://ad.org.br/locations/1-belem/',
      rawName: 'Assembleia de Deus Ministério do Belém — Belém',
      rawStreetAndNumber: 'Rua Dr. Fomm, 140',
      rawNeighborhood: 'Belenzinho',
      rawCity: 'São Paulo',
      rawState: 'SP',
      rawCep: '03163-030',
      rawPhone: '(11)2796-9122',
      rawEmail: 'secretaria@ad.org.br',
      rawWebsite: '',
    })

    // Setor 5: reused demo slug preserved, space-separated "Centro Osasco" split
    expect(rows[1]).toMatchObject({
      denomination: 'AD BELÉM',
      sourceId: 'post-220',
      sourceUrl: 'https://ad.org.br/locations/wise-church-main-location/',
      rawName: 'Assembleia de Deus Ministério do Belém — Osasco',
      rawStreetAndNumber: 'R. Alice Manholer Piteri, 307',
      rawNeighborhood: 'Centro',
      rawCity: 'Osasco',
      rawState: 'SP',
      rawCep: '06018-160',
      rawPhone: '',
      rawEmail: '',
    })

    // Setor 123: multiline address with \n separators
    expect(rows[2]).toMatchObject({
      sourceId: 'post-3020',
      rawName: 'Assembleia de Deus Ministério do Belém — Igaratá',
      rawStreetAndNumber: 'Av. Benedito Rodrigues de Freitas, 384',
      rawNeighborhood: 'Centro',
      rawCity: 'Igaratá',
      rawState: 'SP',
      rawCep: '12350-000',
    })

    // Setor 113: title without dash, glued Roman numeral + São Paulo, CEP: prefix
    expect(rows[3]).toMatchObject({
      sourceId: 'post-3010',
      rawName: 'Assembleia de Deus Ministério do Belém — Vila Fátima',
      rawStreetAndNumber: 'Rua das Flores, 50',
      rawNeighborhood: 'Vila Dom Pedro II',
      rawCity: 'São Paulo',
      rawState: 'SP',
      rawCep: '04266-000',
    })

    // Setor 46: spaced dash fixed to Embu-Guaçu, parenthetical glued neighborhood split
    expect(rows[4]).toMatchObject({
      sourceId: 'post-2960',
      rawName: 'Assembleia de Deus Ministério do Belém — Embu-Guaçu',
      rawStreetAndNumber: 'Rua Boa Vista, 99',
      rawNeighborhood: 'Vila Sao Silvestre (Zona Leste)',
      rawCity: 'São Paulo',
      rawState: 'SP',
      rawCep: '08111-110',
    })

    // Direct address parser edge cases: comma-separated, placeholder "A Definir", and neighborhood containing city name ("Jardim Nova Itapevi")
    expect(
      parseAdBelemAddress('Rua Santa Cruz, 808 - Vila Santa Libania, Bragança Paulista - SP, 12904-000', 'Bragança Paulista'),
    ).toEqual({
      streetAndNumber: 'Rua Santa Cruz, 808',
      neighborhood: 'Vila Santa Libania',
      city: 'Bragança Paulista',
      uf: 'SP',
      cep: '12904-000',
    })

    expect(
      parseAdBelemAddress('Av. NIterói, 352 - A Definir\nItapecerica da Serra - SP\n06850-200', 'Itapecerica da Serra'),
    ).toEqual({
      streetAndNumber: 'Av. NIterói, 352',
      neighborhood: '',
      city: 'Itapecerica da Serra',
      uf: 'SP',
      cep: '06850-200',
    })

    expect(parseAdBelemAddress('R. Manoel Quiles, 37 - Jardim Nova Itapevi', 'Itapevi')).toEqual({
      streetAndNumber: 'R. Manoel Quiles, 37',
      neighborhood: 'Jardim Nova Itapevi',
      city: 'Itapevi',
      uf: 'SP',
      cep: '',
    })

    expect(
      parseAdBelemAddress('R. José Oiticica, 156 - Jardim Ipanema(Zona Leste)São Paulo - SP, 03578-080', 'Jd. Itapema'),
    ).toEqual({
      streetAndNumber: 'R. José Oiticica, 156',
      neighborhood: 'Jardim Ipanema (Zona Leste)',
      city: 'São Paulo',
      uf: 'SP',
      cep: '03578-080',
    })
  })
})
