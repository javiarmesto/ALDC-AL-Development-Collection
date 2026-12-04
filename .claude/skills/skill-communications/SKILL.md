---
name: skill-communications
description: "Rules for every message the user will send to another person as themselves: a Teams message or chat reply, an Outlook email or reply, a ticket reply (Freshdesk or any other), a comment for a customer or a colleague. Applies the same whether the text goes out through a connector (Outlook, Teams, Freshdesk) or is given as text to copy and paste. Use it every time the user asks to write, draft, answer, reply to, shorten or rewrite such a message, also in Italian: 'scrivi una mail', 'rispondi al ticket', 'messaggio Teams', 'bozza email', 'rispondi al cliente', 'scrivi a Mario'. Loads the humanizer skill, writes in the first person, keeps it short."
---

# Messages the user sends as themselves

The user signs the message. It has to read as if they wrote it.

## Rules

1. **Humanizer first.** Load the `bc-dev:humanizer` skill (it ships with this plugin; any installed humanizer skill also works). Write the draft, run it through the humanizer rules, then show it or put it in the draft.
2. **First person.** The user is the writer: "I checked", "we fixed it in version 28.3", "I'll send it tomorrow". Never write about the user in the third person. Never mention Claude, an assistant, AI or "the system" as the author. No wrapper text inside the message ("Here is a draft:").
3. **Short.** Only what the reader needs: the answer, the action, the date, the question. No preamble, no recap, no closing filler. Write a longer message only when the user asks for detail.
4. **Fit the channel.**
   - Teams: a few lines, no headings, no bold labels.
   - Email: greeting, body, sign-off with the user's name. Subject line when it is a new email.
   - Ticket reply: what was found or done, the status, the next step for the customer.
5. **Language and tone of the thread.** Reply in the language the recipient wrote in. Keep the user's register (tu or Lei, first names or not).
6. **No invented facts.** No dates, versions, promises or names the user or the sources did not give. If something is missing, ask the user or leave a clear placeholder like `[date]`.
7. **Sending is the user's call.** Prefer a draft. Send through a connector only after the user's explicit OK for that message.

These rules decide how the message text reads. The other rules of this plugin still hold: what may go to a customer, which tools may send, what needs confirmation.
