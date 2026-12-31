import { Section, Text, Link, Button } from '@react-email/components'
import React from 'react'
import {
  APOLOGETIA_BUTTON_BASE,
  APOLOGETIA_COLORS,
  APOLOGETIA_FONT,
  APOLOGETIA_SECTION_SIDE_PADDING,
  ApologetiaEmailShell,
} from './apologetia-layout'

export interface ApologetiaChurchSearchStaffEmailProps {
  email: string
  phone: string
  cep: string
  travelModeLabel: string
  nearestChurchName: string
  searchedAtBrt: string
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

function SearchDetailRow({ label, value, last = false }: Readonly<{ label: string; value: string; last?: boolean }>) {
  return (
    <Text style={last ? { ...ROW_STYLE, margin: 0 } : ROW_STYLE}>
      <strong style={{ color: APOLOGETIA_COLORS.navy }}>{`${label}:`}</strong> {value}
    </Text>
  )
}

export function ApologetiaChurchSearchStaffEmail({
  email,
  phone,
  cep,
  travelModeLabel,
  nearestChurchName,
  searchedAtBrt,
  assetsBaseUrl,
}: Readonly<ApologetiaChurchSearchStaffEmailProps>) {
  return (
    <ApologetiaEmailShell
      previewText={`Nova busca de igreja no ApologetIA — CEP ${cep} (${email})`}
      heroTitle="Nova busca de igreja"
      heroSubtitle="Um visitante procurou uma igreja perto de casa pelo ApologetIA."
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
            <Text style={ROW_STYLE}>
              <strong style={{ color: APOLOGETIA_COLORS.navy }}>E-mail:</strong>{' '}
              <Link
                href={`mailto:${email}`}
                style={{ color: APOLOGETIA_COLORS.navy, textDecoration: 'underline', wordBreak: 'break-word' }}
              >
                {email}
              </Link>
            </Text>
            <SearchDetailRow label="Telefone" value={phone} />
            <SearchDetailRow label="CEP" value={cep} />
            <SearchDetailRow label="Como vai" value={travelModeLabel} />
            <SearchDetailRow label="Igreja mais próxima" value={nearestChurchName} />
            <SearchDetailRow label="Data/Hora (BRT)" value={searchedAtBrt} last />
          </Section>
        </Section>
        <Button
          href={`mailto:${email}`}
          style={{ ...APOLOGETIA_BUTTON_BASE, backgroundColor: APOLOGETIA_COLORS.orange }}
        >
          Responder para o visitante
        </Button>
      </Section>
    </ApologetiaEmailShell>
  )
}
