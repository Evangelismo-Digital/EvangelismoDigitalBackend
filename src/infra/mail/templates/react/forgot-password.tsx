import { Text, Section, Button, Link } from '@react-email/components'
import React from 'react'
import {
  APOLOGETIA_BUTTON_BASE,
  APOLOGETIA_COLORS,
  APOLOGETIA_FONT,
  APOLOGETIA_SECTION_SIDE_PADDING,
  ApologetiaEmailShell,
} from './apologetia-layout'

interface ForgotPasswordEmailProps {
  userName: string
  resetUrl: string
  appName: string
  expiresInMinutes: number
  expiresAtFormatted?: string
  assetsBaseUrl?: string
}

const DEFAULT_ASSETS_BASE_URL = 'https://evangelismo-digital-sage.vercel.app'

const BODY_TEXT_STYLE = {
  margin: '0 0 16px',
  fontFamily: APOLOGETIA_FONT,
  fontSize: '16px',
  lineHeight: '26px',
  color: APOLOGETIA_COLORS.text,
} as const

export function ForgotPasswordEmail({
  userName,
  resetUrl,
  appName,
  expiresInMinutes,
  expiresAtFormatted,
  assetsBaseUrl = DEFAULT_ASSETS_BASE_URL,
}: Readonly<ForgotPasswordEmailProps>) {
  const validityCopy = expiresAtFormatted
    ? `Este link é válido por ${expiresInMinutes} minutos (até ${expiresAtFormatted}).`
    : `Este link é válido por ${expiresInMinutes} minutos.`
  return (
    <ApologetiaEmailShell
      previewText={`Redefina sua senha no ${appName}. O link expira em ${expiresInMinutes} minutos.`}
      heroTitle="Recuperação de Senha"
      heroSubtitle="Use o botão abaixo para criar uma nova senha com segurança."
      assetsBaseUrl={assetsBaseUrl}
      footer={
        <Text style={{ margin: 0, fontSize: '13px', lineHeight: '20px', color: APOLOGETIA_COLORS.muted }}>
          Se você não solicitou a recuperação de senha, ignore este e-mail com segurança.
        </Text>
      }
    >
      <Section
        className="ap-section"
        style={{ ...APOLOGETIA_SECTION_SIDE_PADDING, paddingTop: '28px', paddingBottom: '32px' }}
      >
        <Text
          style={{
            margin: '0 0 16px',
            fontSize: '20px',
            lineHeight: '28px',
            fontWeight: 700,
            color: APOLOGETIA_COLORS.navy,
          }}
        >
          {`Olá, ${userName}!`}
        </Text>
        <Text style={BODY_TEXT_STYLE}>
          Recebemos uma solicitação para redefinir a sua senha. Para continuar, toque no botão abaixo:
        </Text>
        <Section style={{ paddingTop: '4px', paddingBottom: '20px' }}>
          <Button href={resetUrl} style={{ ...APOLOGETIA_BUTTON_BASE, backgroundColor: APOLOGETIA_COLORS.orange }}>
            Redefinir senha
          </Button>
        </Section>
        <Section style={{ paddingBottom: '20px' }}>
          <Section
            className="ap-card"
            style={{
              backgroundColor: APOLOGETIA_COLORS.cardBg,
              borderLeft: `4px solid ${APOLOGETIA_COLORS.orange}`,
              borderRadius: '10px',
              padding: '16px',
            }}
          >
            <Text style={{ margin: '0 0 6px', fontSize: '14px', lineHeight: '20px', color: APOLOGETIA_COLORS.muted }}>
              Ou copie e cole este link no seu navegador:
            </Text>
            <Link
              href={resetUrl}
              style={{
                fontSize: '14px',
                lineHeight: '22px',
                color: APOLOGETIA_COLORS.navy,
                textDecoration: 'underline',
                wordBreak: 'break-all',
              }}
            >
              {resetUrl}
            </Link>
          </Section>
        </Section>
        <Text style={BODY_TEXT_STYLE}>{validityCopy}</Text>
        <Text style={{ margin: 0, fontSize: '16px', lineHeight: '26px', color: APOLOGETIA_COLORS.text }}>
          Atenciosamente,
          <br />
          <strong style={{ color: APOLOGETIA_COLORS.navy }}>{`Equipe ${appName}`}</strong>
        </Text>
      </Section>
    </ApologetiaEmailShell>
  )
}
