import { describe, it, expect } from 'vitest'
import { render } from '@react-email/render'
import React from 'react'
import { ApologetiaWelcomeEmail } from './apologetia-welcome'
import { ApologetiaStaffNotificationEmail } from './apologetia-staff-notification'
import { ApologetiaChurchSearchStaffEmail } from './apologetia-church-search-staff'
import { ForgotPasswordEmail } from './forgot-password'
import { contactStaffSubjectTextTemplate } from '../contact-staff/contact-staff-subject-text'
import { decisionForChristStaffSubjectText } from '../decision-for-christ-staff/decision-for-christ-staff-subject-text'

const BASE_URL = 'https://evangelismo-digital-sage.vercel.app'
const REPLY_TO = 'equipe@apologetia.com.br'

describe('ApologetiaWelcomeEmail', () => {
  it('renders the approved ApologetIA welcome layout without Constant Contact merge tags or CDN links', async () => {
    const html = await render(
      React.createElement(ApologetiaWelcomeEmail, {
        name: 'João',
        decisaoPorCristo: false,
        assetsBaseUrl: BASE_URL,
        replyToEmail: REPLY_TO,
      }),
    )

    expect(html).toContain('Olá, João!')
    expect(html).toContain('Que bom ter você aqui!')
    expect(html).toContain(`${BASE_URL}/apologetia.png`)
    expect(html).toContain(`${BASE_URL}/faithtech-white.png`)
    expect(html).toContain(`${BASE_URL}/artigo/deus-existe`)
    expect(html).toContain('https://www.reddit.com/r/PensoEAcredito/')
    expect(html).toContain(`${BASE_URL}/encontre-uma-igreja`)
    expect(html).toContain(REPLY_TO)
    expect(html).not.toContain('files.constantcontact.com')
    expect(html).not.toContain('[[FIRSTNAME')
    expect(html).not.toContain('[[unsubscribe]]')
    expect(html).not.toContain('[[trackingImage]]')
    expect(html).not.toContain('sua decisão por Jesus')
  })

  it('falls back to "Olá, boas-vindas!" when name is blank and adds a pastoral callout when decisaoPorCristo is true', async () => {
    const html = await render(
      React.createElement(ApologetiaWelcomeEmail, {
        name: '   ',
        decisaoPorCristo: true,
        assetsBaseUrl: BASE_URL,
        replyToEmail: REPLY_TO,
      }),
    )

    expect(html).toContain('Olá, boas-vindas!')
    expect(html).toContain('sua decisão por Jesus')
  })
})

describe('ApologetiaStaffNotificationEmail', () => {
  it('renders an ApologetIA staff card with decision badge, formatted contact fields, and direct mailto CTA', async () => {
    const html = await render(
      React.createElement(ApologetiaStaffNotificationEmail, {
        name: 'Maria',
        lastName: 'Souza',
        email: 'maria@example.com',
        phone: '(21) 98765-4321',
        location: 'Niterói, RJ',
        decisaoPorCristo: true,
        assetsBaseUrl: BASE_URL,
      }),
    )

    expect(html).toContain('Decisão por Cristo')
    expect(html).toContain('Maria Souza')
    expect(html).toContain('maria@example.com')
    expect(html).toContain('mailto:maria@example.com')
    expect(html).toContain('Telefone:')
    expect(html).toContain('(21) 98765-4321')
    expect(html).toContain('Niterói, RJ')
    expect(html).toContain(`${BASE_URL}/apologetia.png`)
  })

  it('renders regular contact mode without phone or location rows when omitted', async () => {
    const html = await render(
      React.createElement(ApologetiaStaffNotificationEmail, {
        name: 'Pedro',
        lastName: 'Lima',
        email: 'pedro@example.com',
        decisaoPorCristo: false,
        assetsBaseUrl: BASE_URL,
      }),
    )

    expect(html).toContain('Novo contato')
    expect(html).toContain('Pedro Lima')
    expect(html).not.toContain('Telefone:')
    expect(html).not.toContain('Localização:')
  })

  it('provides clean single-line trimmed subjects for staff emails with category tags and optional protocol codes', () => {
    expect(contactStaffSubjectTextTemplate()).toBe('[Contato] Novo formulário enviado')
    expect(decisionForChristStaffSubjectText()).toBe('[Decisão] Nova decisão por Cristo registrada')
    expect(contactStaffSubjectTextTemplate('Maria\nSouza', '01a2c8e7-2914-724c-878b-f907d48f3ab1')).toBe(
      '[Contato] Maria Souza — #8F3AB1',
    )
    expect(decisionForChristStaffSubjectText('João Pedro', '01a2c8e7-2914-724c-878b-f907d44c91a2')).toBe(
      '[Decisão] João Pedro — #4C91A2',
    )
  })
})

describe('ApologetiaChurchSearchStaffEmail', () => {
  it('renders a mobile-first ApologetIA church-search staff card with formatted details and visitor mailto CTA', async () => {
    const html = await render(
      React.createElement(ApologetiaChurchSearchStaffEmail, {
        email: 'maria@example.com',
        phone: '(21) 98765-4321',
        cep: '24020-085',
        travelModeLabel: 'a pé',
        nearestChurchName: 'Igreja Batista Central',
        searchedAtBrt: '30/12/2026, 18:10:00',
        assetsBaseUrl: BASE_URL,
      }),
    )

    expect(html).toContain('Nova busca de igreja')
    expect(html).toContain('maria@example.com')
    expect(html).toContain('mailto:maria@example.com')
    expect(html).toContain('(21) 98765-4321')
    expect(html).toContain('24020-085')
    expect(html).toContain('a pé')
    expect(html).toContain('Igreja Batista Central')
    expect(html).toContain('30/12/2026, 18:10:00')
    expect(html).toContain(`${BASE_URL}/apologetia.png`)
    expect(html).toContain('name="viewport"')
    expect(html).toContain('@media only screen and (min-width: 600px)')
    expect(html).toContain('width:100%')
  })
})

describe('Mobile-first email layout across all ApologetIA templates', () => {
  it('applies mobile-first edge-to-edge base styles, viewport meta, desktop @media query, real card spacing wrappers, and full-width buttons on Welcome email', async () => {
    const html = await render(
      React.createElement(ApologetiaWelcomeEmail, {
        name: 'Maria',
        decisaoPorCristo: true,
        assetsBaseUrl: BASE_URL,
        replyToEmail: REPLY_TO,
      }),
    )

    expect(html).toContain('name="viewport"')
    expect(html).toContain('width=device-width')
    expect(html).toContain('@media only screen and (min-width: 600px)')
    // Mobile-first edge-to-edge body and narrow side gutters (14px, never squeezed 36px inline)
    expect(html).not.toContain('padding:32px 36px')
    expect(html).not.toContain('padding:0 36px')
    expect(html).toContain('padding-left:14px')
    expect(html).toContain('padding-right:14px')
    // Structural table-cell card spacing instead of collapsible margin-bottom on nested tables
    expect(html).toContain('padding-bottom:16px')
    expect(html).toContain('padding-bottom:20px')
    // Touch-friendly full-width mobile buttons
    expect(html).toContain('width:100%')
    expect(html).toContain('box-sizing:border-box')
  })

  it('applies mobile-first width, generous spacing, full-width reply CTA, and long-email word-break on Staff notification email', async () => {
    const html = await render(
      React.createElement(ApologetiaStaffNotificationEmail, {
        name: 'Pedro',
        lastName: 'Amaro',
        email: 'um-email-muito-longo-para-testar-mobile@dominio-extenso.example.com',
        phone: '(21) 98765-4321',
        location: 'Niterói, RJ',
        ipAddress: '127.0.0.1',
        decisaoPorCristo: true,
        assetsBaseUrl: BASE_URL,
      }),
    )

    expect(html).toContain('name="viewport"')
    expect(html).toContain('@media only screen and (min-width: 600px)')
    expect(html).not.toContain('padding:28px 36px')
    expect(html).toContain('padding-left:14px')
    expect(html).toContain('word-break:break-word')
    expect(html).toContain('width:100%')
    expect(html).toContain('box-sizing:border-box')
  })

  it('unifies ForgotPasswordEmail on the mobile-first ApologetIA shell with viewport, brand assets, and breakable reset link', async () => {
    const html = await render(
      React.createElement(ForgotPasswordEmail, {
        userName: 'Carla',
        resetUrl: 'https://evangelismo-digital-sage.vercel.app/reset-password/abc123',
        appName: 'ApologetIA',
        expiresInMinutes: 15,
        assetsBaseUrl: BASE_URL,
      }),
    )

    expect(html).toContain('name="viewport"')
    expect(html).toContain('@media only screen and (min-width: 600px)')
    expect(html).toContain(`${BASE_URL}/apologetia.png`)
    expect(html).toContain(`${BASE_URL}/faithtech-white.png`)
    expect(html).toContain('https://evangelismo-digital-sage.vercel.app/reset-password/abc123')
    expect(html).toContain('word-break:break-all')
    expect(html).toContain('width:100%')
  })
})
