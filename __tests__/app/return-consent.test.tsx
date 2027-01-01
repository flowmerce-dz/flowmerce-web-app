// Page client /return/[token] : les deux accords, et le même texte que le
// formulaire servi aux boutiques.
import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { ConsentBlock } from '@/app/return/[token]/consent-block'
import { buildReturnForm } from '@/lib/services/return-form-builder'

const noop = () => {}
const html = renderToStaticMarkup(
  <ConsentBlock companyName="Boutique Atlas" consent={false} trainingConsent={false} onConsent={noop} onTrainingConsent={noop} />,
)
const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
const section = buildReturnForm({ companyName: 'Boutique', website: null }, null).sections.find((s) => s.id === 'consent')!

describe('accords de la page hébergée', () => {
  it('deux cases décochées : la première obligatoire, la seconde facultative', () => {
    const inputs = html.match(/<input[^>]*>/g)!
    expect(inputs).toHaveLength(2)
    expect(inputs[0]).toMatch(/id="data_consent"/)
    expect(inputs[0]).toMatch(/required/)
    expect(inputs[1]).toMatch(/id="data_training_consent"/)
    expect(inputs[1]).not.toMatch(/required/)
    for (const input of inputs) expect(input).not.toMatch(/checked/)
  })

  it('indique la boutique à contacter, sous le texte et avant les cases', () => {
    const contact = html.indexOf('Pour toute question sur votre réclamation, contactez Boutique Atlas.')
    expect(contact).toBeGreaterThan(html.indexOf('</ul>'))
    expect(contact).toBeLessThan(html.indexOf('<input'))
  })

  it('même titre, même texte et mêmes libellés que le formulaire intégré', () => {
    expect(text).toContain(section.title)
    expect(text.replace(/ +/g, ' ')).toContain(section.description!.slice(0, 60))
    for (const sentence of section.description!.split(/(?<=\.) /)) expect(text).toContain(sentence)
    for (const field of section.fields) expect(text).toContain(field.placeholder!)
  })
})
