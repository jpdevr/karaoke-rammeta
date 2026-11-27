import { ArrowLeft, Cookie, Mic } from 'lucide-react'
import { useEffect, useRef } from 'react'
import './site-information.css'

type Page = 'privacy' | 'about'
type AcknowledgementProps = { onAcknowledge: () => void }

const projectDescription = 'O Rammeta Karaokê é um projeto sem fins lucrativos, para estudo próprio e apenas diversão com os amigos. A pontuação é aproximada e pode variar bastante, não a leve muito a sério.'

const microphoneGuidance = (
  <>Infelizmente o protótipo atual depende muito da qualidade do seu microfone, caso esteja sofrendo problemas, tente outro dispositivo ou me contate através de <a className="support-email" href="mailto:suporte@jpdevr.com">suporte@jpdevr.com</a></>
)

function PrivacyContent() {
  return (
    <>
      <section aria-labelledby="privacy-microphone">
        <h2 id="privacy-microphone">Uso do microfone</h2>
        <p>O karaokê solicita acesso ao microfone quando você inicia uma faixa com pontuação. Você controla essa permissão nas configurações do navegador e pode revogá-la a qualquer momento.</p>
        <p>Sua voz é analisada em tempo real no navegador para exibir a forma de onda e calcular a pontuação. O Rammeta não grava nem envia o áudio do microfone. O acesso ao microfone é liberado ao terminar ou sair da faixa.</p>
        <p>Se você recusar a permissão ou o microfone estiver indisponível, a opção <strong>Praticar sem microfone</strong> permite acompanhar a faixa sem pontuação.</p>
      </section>
      <section aria-labelledby="privacy-storage">
        <h2 id="privacy-storage">Cookies e armazenamento local</h2>
        <p>O Rammeta usa o armazenamento local do navegador para lembrar seu tema, as faixas abertas, suas pontuações e a confirmação dos avisos. O áudio das músicas pode ficar em cache no dispositivo para agilizar a próxima reprodução.</p>
        <p>O aplicativo não usa cookies de publicidade, rastreadores ou ferramentas de análise de audiência. Você pode apagar o histórico e as preferências limpando os dados deste site nas configurações do navegador. Ao limpar esses dados, os avisos voltam a aparecer.</p>
      </section>
    </>
  )
}

function AboutContent() {
  return (
    <>
      <section aria-labelledby="about-purpose">
        <h2 id="about-purpose">Um projeto para estudar e se divertir</h2>
        <p>{projectDescription}</p>
      </section>
      <section aria-labelledby="about-score">
        <h2 id="about-score">Qualidade do microfone</h2>
        <p>{microphoneGuidance}</p>
      </section>
    </>
  )
}

export function InformationPage({ page }: { page: Page }) {
  return (
    <main className="information-page layout" id="principal">
      <a className="information-page__back" href="/">
        <ArrowLeft size={18} aria-hidden="true" />
        Voltar às músicas
      </a>
      <article className="information-page__card">
        <h1>{page === 'privacy' ? 'Aviso de privacidade' : 'Sobre o projeto'}</h1>
        {page === 'privacy' ? <PrivacyContent /> : <AboutContent />}
      </article>
    </main>
  )
}

export function PrototypeNotice({ onAcknowledge }: AcknowledgementProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const acknowledgeButton = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    dialog.showModal()
    acknowledgeButton.current?.focus({ preventScroll: true })
    return () => dialog.close()
  }, [])

  return (
    <dialog ref={dialogRef} className="prototype-notice" aria-labelledby="prototype-notice-title" aria-describedby="prototype-notice-description" onCancel={(event) => event.preventDefault()}>
      <div className="prototype-notice__header">
        <div className="prototype-notice__icon"><Mic size={27} strokeWidth={2.5} aria-hidden="true" /></div>
        <h2 id="prototype-notice-title">Aviso sobre a qualidade de uso</h2>
      </div>
      <div id="prototype-notice-description">
        <p>{projectDescription}</p>
        <p className="prototype-notice__highlight">{microphoneGuidance}</p>
      </div>
      <div className="prototype-notice__actions">
        <button type="button" ref={acknowledgeButton} className="action action--round" onClick={() => {
          dialogRef.current?.close()
          onAcknowledge()
        }}>Entendi</button>
        <nav aria-label="Informações sobre o karaokê">
          <a href="/privacidade">Privacidade</a>
          <a href="/sobre">Sobre o projeto</a>
        </nav>
      </div>
    </dialog>
  )
}

export function StorageNotice({ onAcknowledge }: AcknowledgementProps) {
  return (
    <aside className="storage-notice" aria-labelledby="storage-notice-title">
      <div className="storage-notice__icon"><Cookie size={23} strokeWidth={2.2} aria-hidden="true" /></div>
      <div className="storage-notice__content">
        <h2 id="storage-notice-title">Cookies e armazenamento local</h2>
        <p>O navegador guarda suas preferências e pontuações neste dispositivo. <a href="/privacidade">Aviso de privacidade</a></p>
      </div>
      <button type="button" className="action action--round" onClick={onAcknowledge}>Entendi</button>
    </aside>
  )
}
