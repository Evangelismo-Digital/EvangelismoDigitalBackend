import { Section, Text, Heading, Link, Button } from '@react-email/components'
import React from 'react'
import {
  APOLOGETIA_BUTTON_BASE,
  APOLOGETIA_COLORS,
  APOLOGETIA_FONT,
  APOLOGETIA_SECTION_SIDE_PADDING,
  ApologetiaEmailShell,
  normalizeAssetsBaseUrl,
} from './apologetia-layout'

export interface ApologetiaWelcomeEmailProps {
  name: string
  decisaoPorCristo: boolean
  assetsBaseUrl: string
  replyToEmail?: string
}

const STARTER_ARTICLES = [
  {
    slug: 'deus-existe',
    title: 'Deus existe?',
    summary: 'Existem razões para acreditar na existência de Deus?',
  },
  {
    slug: 'se-deus-e-bom-por-que-existe-o-mal',
    title: 'Se Deus é bom, por que o mal existe?',
    summary: 'Como conciliar a bondade de Deus com o sofrimento humano?',
  },
  {
    slug: 'todos-os-caminhos-levam-a-deus',
    title: 'Todos os caminhos levam a Deus?',
    summary: 'O que torna a mensagem de Jesus diferente das demais religiões?',
  },
] as const

const BODY_TEXT_STYLE = {
  margin: '0 0 16px',
  fontFamily: APOLOGETIA_FONT,
  fontSize: '16px',
  lineHeight: '26px',
  color: APOLOGETIA_COLORS.text,
} as const

function DecisionCallout() {
  return (
    <Section className="ap-section" style={{ ...APOLOGETIA_SECTION_SIDE_PADDING, paddingBottom: '24px' }}>
      <Section
        className="ap-card"
        style={{
          backgroundColor: APOLOGETIA_COLORS.warmBg,
          borderLeft: `4px solid ${APOLOGETIA_COLORS.orange}`,
          borderRadius: '10px',
          padding: '18px 16px',
        }}
      >
        <Text
          style={{
            margin: '0 0 8px',
            fontSize: '17px',
            lineHeight: '24px',
            fontWeight: 700,
            color: APOLOGETIA_COLORS.navy,
          }}
        >
          Que alegria saber da sua decisão por Jesus!
        </Text>
        <Text style={{ margin: 0, fontSize: '15px', lineHeight: '24px', color: APOLOGETIA_COLORS.text }}>
          Nossa equipe recebeu seu contato e terá imenso prazer em caminhar com você nessa nova jornada. Se quiser
          conversar agora, basta responder a este e-mail.
        </Text>
      </Section>
    </Section>
  )
}

function WelcomeIntro({ greeting }: Readonly<{ greeting: string }>) {
  return (
    <Section
      className="ap-section"
      style={{ ...APOLOGETIA_SECTION_SIDE_PADDING, paddingTop: '28px', paddingBottom: '12px' }}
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
        {greeting}
      </Text>
      <Text style={BODY_TEXT_STYLE}>
        Você já se perguntou se existe um propósito para a vida, se a ciência e a fé são compatíveis ou se há razões
        para acreditar em Deus?
      </Text>
      <Text style={BODY_TEXT_STYLE}>
        O <strong style={{ color: APOLOGETIA_COLORS.navy }}>ApologetIA</strong> nasceu para ajudar pessoas como você a
        explorar essas e outras grandes questões da existência humana à luz da Bíblia, da ciência, da filosofia e da
        razão.
      </Text>
      <Text style={BODY_TEXT_STYLE}>
        Queremos oferecer um espaço onde você possa fazer perguntas, examinar argumentos, compartilhar suas dúvidas e
        conhecer mais profundamente a mensagem de Jesus Cristo.
      </Text>
    </Section>
  )
}

function StarterArticles({ baseUrl }: Readonly<{ baseUrl: string }>) {
  return (
    <Section
      className="ap-section"
      style={{ ...APOLOGETIA_SECTION_SIDE_PADDING, paddingTop: '8px', paddingBottom: '28px' }}
    >
      <Heading
        as="h2"
        style={{ margin: '0 0 12px', fontSize: '22px', lineHeight: '28px', color: APOLOGETIA_COLORS.navy }}
      >
        Por onde começar?
      </Heading>
      <Text style={BODY_TEXT_STYLE}>Selecionamos três artigos para você iniciar essa reflexão.</Text>
      {STARTER_ARTICLES.map((article) => (
        <Section key={article.slug} style={{ paddingBottom: '16px' }}>
          <Section
            className="ap-card"
            style={{
              backgroundColor: APOLOGETIA_COLORS.cardBg,
              borderLeft: `4px solid ${APOLOGETIA_COLORS.orange}`,
              borderRadius: '10px',
              padding: '18px 16px',
            }}
          >
            <Link
              href={`${baseUrl}/artigo/${article.slug}`}
              style={{
                fontSize: '17px',
                lineHeight: '24px',
                fontWeight: 700,
                color: APOLOGETIA_COLORS.navy,
                textDecoration: 'underline',
              }}
            >
              {article.title}
            </Link>
            <Text style={{ margin: '6px 0 0', fontSize: '15px', lineHeight: '23px', color: APOLOGETIA_COLORS.muted }}>
              {article.summary}
            </Text>
          </Section>
        </Section>
      ))}
      <Section style={{ paddingTop: '6px' }}>
        <Button
          href={`${baseUrl}/artigos`}
          style={{ ...APOLOGETIA_BUTTON_BASE, backgroundColor: APOLOGETIA_COLORS.orange }}
        >
          Explorar todos os artigos
        </Button>
      </Section>
    </Section>
  )
}

function CommunityAndChurch({ baseUrl }: Readonly<{ baseUrl: string }>) {
  return (
    <Section className="ap-section" style={{ ...APOLOGETIA_SECTION_SIDE_PADDING, paddingBottom: '24px' }}>
      <Section style={{ paddingBottom: '20px' }}>
        <Section
          className="ap-card"
          style={{
            backgroundColor: APOLOGETIA_COLORS.warmBg,
            borderRadius: '12px',
            padding: '22px 18px',
          }}
        >
          <Heading
            as="h2"
            style={{ margin: '0 0 10px', fontSize: '20px', lineHeight: '26px', color: APOLOGETIA_COLORS.navy }}
          >
            Vamos continuar essa conversa?
          </Heading>
          <Text style={BODY_TEXT_STYLE}>
            Conheça a comunidade <strong style={{ color: APOLOGETIA_COLORS.navy }}>PensoEAcredito</strong>, no Reddit, e
            participe de conversas respeitosas sobre fé, ciência e a mensagem de Jesus.
          </Text>
          <Button
            href="https://www.reddit.com/r/PensoEAcredito/"
            style={{ ...APOLOGETIA_BUTTON_BASE, backgroundColor: APOLOGETIA_COLORS.navy, fontSize: '15px' }}
          >
            Participar do r/PensoEAcredito
          </Button>
        </Section>
      </Section>
      <Section
        className="ap-card"
        style={{ backgroundColor: APOLOGETIA_COLORS.canvas, borderRadius: '12px', padding: '22px 18px' }}
      >
        <Heading
          as="h2"
          style={{ margin: '0 0 10px', fontSize: '20px', lineHeight: '26px', color: APOLOGETIA_COLORS.navy }}
        >
          Procurando uma igreja perto de você?
        </Heading>
        <Text style={BODY_TEXT_STYLE}>
          A fé cristã também é vivida em comunidade. Encontre igrejas próximas à sua localização para caminhar junto.
        </Text>
        <Button
          href={`${baseUrl}/encontre-uma-igreja`}
          style={{ ...APOLOGETIA_BUTTON_BASE, backgroundColor: APOLOGETIA_COLORS.navy, fontSize: '15px' }}
        >
          Encontrar uma igreja
        </Button>
      </Section>
    </Section>
  )
}

function WelcomeFooter({ baseUrl, replyToEmail }: Readonly<{ baseUrl: string; replyToEmail?: string }>) {
  return (
    <Text style={{ margin: 0, fontSize: '13px', lineHeight: '20px', color: APOLOGETIA_COLORS.muted }}>
      Você recebeu este e-mail porque entrou em contato pelo site do ApologetIA.
      {replyToEmail ? ` Para responder ou solicitar a remoção dos seus dados, escreva para ${replyToEmail}. ` : ' '}
      <Link href={`${baseUrl}/privacidade`} style={{ color: APOLOGETIA_COLORS.navy, textDecoration: 'underline' }}>
        Política de privacidade
      </Link>
    </Text>
  )
}

export function ApologetiaWelcomeEmail({
  name,
  decisaoPorCristo,
  assetsBaseUrl,
  replyToEmail,
}: Readonly<ApologetiaWelcomeEmailProps>) {
  const baseUrl = normalizeAssetsBaseUrl(assetsBaseUrl)
  const trimmedName = name.trim()
  const greeting = trimmedName ? `Olá, ${trimmedName}!` : 'Olá, boas-vindas!'
  const heroSubtitle = decisaoPorCristo ? 'Recebemos seu contato com muita alegria!' : 'Recebemos o seu contato!'

  return (
    <ApologetiaEmailShell
      previewText="Explore as grandes questões da vida, descubra as razões da fé cristã e participe dessa conversa."
      heroTitle="Que bom ter você aqui!"
      heroSubtitle={heroSubtitle}
      assetsBaseUrl={baseUrl}
      footer={<WelcomeFooter baseUrl={baseUrl} replyToEmail={replyToEmail} />}
    >
      <WelcomeIntro greeting={greeting} />
      {decisaoPorCristo && <DecisionCallout />}
      <StarterArticles baseUrl={baseUrl} />
      <CommunityAndChurch baseUrl={baseUrl} />
      <Section
        className="ap-section"
        style={{ ...APOLOGETIA_SECTION_SIDE_PADDING, paddingTop: '4px', paddingBottom: '32px' }}
      >
        <Text style={BODY_TEXT_STYLE}>
          Esperamos que, ao longo dessa caminhada, você encontre respostas para suas perguntas e descubra a esperança, o
          amor e o sentido de vida que encontramos em Jesus Cristo.
        </Text>
        <Text style={{ margin: 0, fontSize: '16px', lineHeight: '26px', color: APOLOGETIA_COLORS.text }}>
          Um abraço,
          <br />
          <strong style={{ color: APOLOGETIA_COLORS.navy }}>Equipe ApologetIA</strong>
        </Text>
      </Section>
    </ApologetiaEmailShell>
  )
}
