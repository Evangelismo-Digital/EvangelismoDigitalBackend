import { Section, Text, Link, Button } from '@react-email/components'
import React from 'react'
import {
  APOLOGETIA_BUTTON_BASE,
  APOLOGETIA_COLORS,
  APOLOGETIA_FONT,
  APOLOGETIA_SECTION_SIDE_PADDING,
  ApologetiaEmailShell,
} from './apologetia-layout'

export interface ApologetiaStaffNotificationEmailProps {
  name: string
  lastName: string
  email: string
  phone?: string
  location?: string
  ipAddress?: string
  decisaoPorCristo: boolean
  assetsBaseUrl: string
}

const ROW_STYLE = {
  margin: '0 0 12px',
  fontFamily: APOLOGETIA_FONT,
  fontSize: '15px',
  lineHeight: '24px',
  color: APOLOGETIA_COLORS.text,
  wordBreak: 'break-word' as const,
} as const

function DetailRow({ label, value, last = false }: Readonly<{ label: string; value?: string; last?: boolean }>) {
  if (!value) return null
  return (
    <Text style={last ? { ...ROW_STYLE, margin: 0 } : ROW_STYLE}>
      <strong style={{ color: APOLOGETIA_COLORS.navy }}>{`${label}:`}</strong> {value}
    </Text>
  )
}

function StaffDetailsCard({
  fullName,
  email,
  phone,
  location,
  ipAddress,
  decisaoPorCristo,
}: Readonly<{
  fullName: string
  email: string
  phone?: string
  location?: string
  ipAddress?: string
  decisaoPorCristo: boolean
}>) {
  const locationDisplay = decisaoPorCristo || location ? location || 'não informado' : undefined

  return (
    <Section style={{ paddingBottom: '24px' }}>
      <Section
        className="ap-card"
        style={{
          backgroundColor: APOLOGETIA_COLORS.cardBg,
          borderLeft: `4px solid ${APOLOGETIA_COLORS.orange}`,
          borderRadius: '10px',
          padding: '20px 16px',
        }}
      >
        <DetailRow label="Nome" value={fullName} />
        <Text style={ROW_STYLE}>
          <strong style={{ color: APOLOGETIA_COLORS.navy }}>E-mail:</strong>{' '}
          <Link
            href={`mailto:${email}`}
            style={{ color: APOLOGETIA_COLORS.navy, textDecoration: 'underline', wordBreak: 'break-word' }}
          >
            {email}
          </Link>
        </Text>
        <DetailRow label="Telefone" value={phone} />
        <DetailRow label="Local" value={locationDisplay} />
        <DetailRow label="Decisão por Cristo" value={decisaoPorCristo ? 'Sim' : 'Não'} last={!ipAddress} />
        <DetailRow label="IP de origem" value={ipAddress} last />
      </Section>
    </Section>
  )
}

export function ApologetiaStaffNotificationEmail({
  name,
  lastName,
  email,
  phone,
  location,
  ipAddress,
  decisaoPorCristo,
  assetsBaseUrl,
}: Readonly<ApologetiaStaffNotificationEmailProps>) {
  const fullName = `${name} ${lastName}`.trim()
  const heroTitle = decisaoPorCristo ? 'Nova Decisão por Cristo!' : 'Novo contato no ApologetIA'
  const heroSubtitle = decisaoPorCristo
    ? 'Atenção pastoral: uma pessoa decidiu por Jesus pelo site.'
    : 'Um visitante preencheu o formulário de contato do site.'

  return (
    <ApologetiaEmailShell
      previewText={`${heroTitle} — ${fullName} (${email})`}
      heroTitle={heroTitle}
      heroSubtitle={heroSubtitle}
      assetsBaseUrl={assetsBaseUrl}
      footer={
        <Text style={{ margin: 0, fontSize: '13px', lineHeight: '20px', color: APOLOGETIA_COLORS.muted }}>
          Notificação interna automática enviada à equipe ApologetIA.
        </Text>
      }
    >
      <Section
        className="ap-section"
        style={{ ...APOLOGETIA_SECTION_SIDE_PADDING, paddingTop: '24px', paddingBottom: '32px' }}
      >
        <StaffDetailsCard
          fullName={fullName}
          email={email}
          phone={phone}
          location={location}
          ipAddress={ipAddress}
          decisaoPorCristo={decisaoPorCristo}
        />
        <Button
          href={`mailto:${email}`}
          style={{ ...APOLOGETIA_BUTTON_BASE, backgroundColor: APOLOGETIA_COLORS.orange }}
        >
          {`Responder para ${name.trim() || 'o visitante'}`}
        </Button>
      </Section>
    </ApologetiaEmailShell>
  )
}
