import { Html, Head, Preview, Body, Container, Section, Img, Link, Text } from '@react-email/components'
import React from 'react'

export const APOLOGETIA_FONT = "'DM Sans', Arial, Helvetica, sans-serif"

export const APOLOGETIA_COLORS = {
  navy: '#0d2b5c',
  navyDark: '#081c3a',
  orange: '#c2410c',
  orangeLight: '#fb923c',
  canvas: '#eaf1fa',
  warmBg: '#fff7ed',
  cardBg: '#f7f9fc',
  text: '#334155',
  muted: '#475569',
  lightText: '#e2e8f0',
} as const

export const APOLOGETIA_SECTION_SIDE_PADDING = {
  paddingLeft: '14px',
  paddingRight: '14px',
} as const

export const APOLOGETIA_BUTTON_BASE = {
  display: 'block',
  width: '100%',
  boxSizing: 'border-box' as const,
  textAlign: 'center' as const,
  color: '#ffffff',
  fontSize: '16px',
  fontWeight: 700,
  borderRadius: '10px',
  padding: '15px 20px',
  textDecoration: 'none',
} as const

const DESKTOP_ENHANCEMENT_CSS = `
@media only screen and (min-width: 600px) {
  .ap-body { padding: 24px 16px !important; }
  .ap-container { border-radius: 14px !important; }
  .ap-hero { padding: 36px 32px !important; }
  .ap-section { padding-left: 32px !important; padding-right: 32px !important; }
  .ap-card { padding: 22px 24px !important; }
  .ap-band { padding: 24px 32px !important; }
  .ap-footer { padding: 20px 32px 24px !important; }
}
`

interface ApologetiaEmailShellProps {
  previewText: string
  heroTitle: string
  heroSubtitle: string
  assetsBaseUrl: string
  children: React.ReactNode
  footer: React.ReactNode
}

function LogoHeader({ baseUrl }: Readonly<{ baseUrl: string }>) {
  return (
    <Section style={{ padding: '18px 16px 14px', textAlign: 'center' }}>
      <Link href={`${baseUrl}/`} style={{ textDecoration: 'none' }}>
        <Img
          src={`${baseUrl}/apologetia.png`}
          width="210"
          height="66"
          alt="ApologetIA"
          style={{ display: 'block', margin: '0 auto', border: 0, width: '210px', maxWidth: '100%', height: 'auto' }}
        />
      </Link>
    </Section>
  )
}

function FaithTechBand({ baseUrl }: Readonly<{ baseUrl: string }>) {
  return (
    <Section className="ap-band" style={{ backgroundColor: APOLOGETIA_COLORS.navyDark, padding: '24px 16px' }}>
      <Img
        src={`${baseUrl}/faithtech-white.png`}
        width="120"
        alt="FaithTech"
        style={{ display: 'block', border: 0, width: '120px', height: 'auto', marginBottom: '12px' }}
      />
      <Text
        style={{
          margin: 0,
          fontFamily: APOLOGETIA_FONT,
          fontSize: '14px',
          lineHeight: '22px',
          color: APOLOGETIA_COLORS.lightText,
        }}
      >
        O ApologetIA é um projeto de evangelismo digital desenvolvido em parceria com a{' '}
        <Link
          href="https://faithtech.com/communities/rio---niteroi"
          style={{ color: APOLOGETIA_COLORS.orangeLight, textDecoration: 'underline' }}
        >
          FaithTech Rio de Janeiro
        </Link>
        .
      </Text>
    </Section>
  )
}

export function normalizeAssetsBaseUrl(url: string): string {
  let end = url.length
  while (end > 0 && url.codePointAt(end - 1) === 47) {
    end -= 1
  }
  return url.slice(0, end)
}

export function ApologetiaEmailShell({
  previewText,
  heroTitle,
  heroSubtitle,
  assetsBaseUrl,
  children,
  footer,
}: Readonly<ApologetiaEmailShellProps>) {
  const baseUrl = normalizeAssetsBaseUrl(assetsBaseUrl)

  return (
    <Html lang="pt-BR">
      <Head>
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <style>{DESKTOP_ENHANCEMENT_CSS}</style>
      </Head>
      <Preview>{previewText}</Preview>
      <Body
        className="ap-body"
        style={{
          margin: 0,
          padding: 0,
          backgroundColor: APOLOGETIA_COLORS.canvas,
          fontFamily: APOLOGETIA_FONT,
        }}
      >
        <Container
          className="ap-container"
          style={{
            maxWidth: '600px',
            width: '100%',
            margin: '0 auto',
            backgroundColor: '#ffffff',
            borderRadius: 0,
            overflow: 'hidden',
          }}
        >
          <LogoHeader baseUrl={baseUrl} />
          <Section
            className="ap-hero"
            style={{
              backgroundColor: APOLOGETIA_COLORS.navy,
              borderTop: `4px solid ${APOLOGETIA_COLORS.orange}`,
              padding: '28px 16px',
              textAlign: 'center',
            }}
          >
            <Text
              style={{ margin: '0 0 8px', fontSize: '26px', lineHeight: '32px', fontWeight: 700, color: '#ffffff' }}
            >
              {heroTitle}
            </Text>
            <Text style={{ margin: 0, fontSize: '16px', lineHeight: '24px', color: APOLOGETIA_COLORS.lightText }}>
              {heroSubtitle}
            </Text>
          </Section>
          {children}
          <FaithTechBand baseUrl={baseUrl} />
          <Section className="ap-footer" style={{ padding: '20px 16px 28px', textAlign: 'center' }}>
            {footer}
          </Section>
        </Container>
      </Body>
    </Html>
  )
}
