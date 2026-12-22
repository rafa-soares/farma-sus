# FarmaSUS — Distribuidora Central

Plataforma web para gestão logística, previsão de demanda e controle de estoque de medicamentos da rede pública de saúde, com redistribuição inteligente entre unidades e alertas automatizados por e-mail.

🔗 **Aplicação em produção / homologação:** [Acessar FarmaSUS](https://hackathon-techgirls-farma-sus-prod.vkd2ex.easypanel.host/index.html)

---

## 📋 Funcionalidades Principais

- **Visão Geral:** Compara a necessidade da rede com o saldo disponível na Distribuidora Central, priorizando automaticamente os atendimentos mais urgentes.
- **Plano de Distribuição:** Sugere quantidades de envio para cada Unidade Básica de Saúde (UBS) com base no consumo médio diário, tempo até a ruptura (*Acaba em*) e validade dos lotes, permitindo ajustes manuais e aprovação em lote.
- **Romaneios e Últimos Despachos:** Consolida tudo o que sai no dia por unidade de destino e mantém o histórico de movimentações.
- **Transferência entre Unidades de Saúde:** Identifica oportunidades de remanejamento direto entre UBSs com sobra de estoque (ou lotes próximos do vencimento) para unidades desabastecidas, sem consumir saldo da central.
- **Análise de Sazonalidade e Projeção:** Exibe o histórico de consumo mensal da rede, projeção futura e índice de intensidade sazonal por mês.
- **Alertas Automáticos por E-mail:** Permite cadastrar um endereço `@gmail.com` para receber relatórios automáticos sempre que houver medicamentos em falta ou sem estoque na rede.

---

## 🏗️ Arquitetura e Tecnologias Utilizadas

O projeto segue uma arquitetura desacoplada entre o front-end estático e a orquestração de automações via **n8n**:

- **Front-end:** HTML5 (`index.html` e `sistema.html`), CSS3 (`css/style.css`) e JavaScript Vanilla (`js/script.js` e `js/api.js`).
- **Automação e Mensageria:** **n8n** responsável pelo recebimento de eventos via Webhook, validação de payload, geração dinâmica de relatório em HTML e envio transacional via **Gmail API (OAuth2)**.
- **Infraestrutura e Deploy:** Hospedagem containerizada via **Easypanel** (com ambientes separados de desenvolvimento e produção integrados às branches do GitHub).

### Fluxo de Notificação (`n8n`)

![Arquitetura do fluxo no n8n](n8n/arquitetura-n8n.png)

1. **Webhook (`POST /webhook/farmasus/alerta-email`):** Recebe o JSON enviado pelo `js/api.js` contendo `email`, `data_simulada` e a lista de `medicamentos` críticos.
2. **Validação (`If`):** Garante via operador lógico `AND` que o destinatário termina com `@gmail.com` e que a lista de medicamentos não está vazia (`length > 0`).
3. **Formatação (`Code in JavaScript`):** Monta o assunto e estrutura o corpo do e-mail em HTML.
4. **Envio (`Gmail - Send a message`):** Realiza o disparo autenticado via OAuth2.
5. **Resposta HTTP (`Respond to Webhook`):** Retorna `{"ok": true}` (HTTP `200`) em caso de sucesso ou `{"ok": false}` (HTTP `400`) quando a validação falha.

> **Nota de Privacidade:** A gravação de execuções bem-sucedidas em produção no n8n é mantida como `Do not save`, evitando a retenção de e-mails dos usuários nos logs do servidor.

---

## 📁 Estrutura de Pastas

```text
farma-sus/
├── css/
│   └── style.css
├── img/
│   ├── produtos/
│   └── profissionais.jpg
├── js/
│   ├── api.js
│   └── script.js
├── n8n/
│   ├── Alerta de estoque.json
│   └── arquitetura-n8n.png
├── index.html
├── README.md
└── sistema.html

```

---

## 🚀 Como Executar o Projeto

### 1. Clonar o repositório
```bash
git clone https://github.com
cd farma-sus
```

### 2. Configurar a integração com o n8n
Abra o arquivo `js/api.js` e verifique as constantes de configuração do alerta por e-mail:
```javascript
const URL_POST_ALERTA_EMAIL = "https://easypanel.host";
const ALERTA_EMAIL_REAL = true;
```
*(Certifique-se de que o workflow no n8n está publicado e com a origem do front-end liberada em **Allowed Origins (CORS)** no nó Webhook).*

### 3. Iniciar localmente
Por ser uma aplicação front-end estática, basta abrir o arquivo `index.html` diretamente no navegador ou servir a pasta com qualquer servidor local (como a extensão **Live Server** do VS Code ou `npx serve .`).
