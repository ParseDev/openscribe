# Demo data for first launch. All people, cases and numbers are fictional.
soap_note = lambda do |subjective:, objective:, assessment:, plan:|
  {
    "template" => "soap",
    "sections" => [
      { "key" => "subjective", "title" => "Subjective", "markdown" => subjective },
      { "key" => "objective", "title" => "Objective", "markdown" => objective },
      { "key" => "assessment", "title" => "Assessment", "markdown" => assessment },
      { "key" => "plan", "title" => "Plan", "markdown" => plan }
    ]
  }
end

Visit.find_or_create_by!(patient_name: "Jordan Avery") do |v|
  v.provider_name = "Dr. Maya Chen"
  v.specialty = "Family Medicine"
  v.occurred_at = 2.hours.ago
  v.status = "done"
  v.model_used = "gpt-4o-mini (demo)"
  v.transcript = <<~TEXT
    Dr. Chen: Good morning Jordan, what brings you in today?
    Jordan: This cough started about ten days ago. It was dry at first, now I'm
    bringing up some yellow phlegm in the mornings. No fever that I measured.
    Dr. Chen: Any shortness of breath, chest pain, wheezing?
    Jordan: A little wheezy when I climb stairs. No chest pain.
    Dr. Chen: Smoking history? Inhaler use?
    Jordan: Quit smoking four years ago. I used an albuterol inhaler years back.
    Dr. Chen: Lungs sound slightly wheezy at the bases. Vitals: temp 98.6, BP 122/78,
    heart rate 84, respirations 16, oxygen 97% on room air. I think this is acute
    bronchitis with mild bronchospasm. We'll do albuterol as needed, fluids, rest,
    and return if fever develops or breathing worsens.
  TEXT
  v.note = soap_note.call(
    subjective: "10-day cough, initially dry, now productive of yellow sputum in the " \
                "mornings. Mild exertional wheeze. Denies fever or chest pain. Former " \
                "smoker (quit 4 years ago); remote albuterol use.",
    objective: "Vitals: T 98.6°F, BP 122/78, HR 84, RR 16, SpO2 97% RA.\n" \
               "Lungs: scattered wheeze at bilateral bases; no rales.",
    assessment: "Acute bronchitis with mild bronchospasm.",
    plan: "- Albuterol HFA 90 mcg: 2 puffs q4-6h PRN wheeze/cough\n" \
          "- Hydration, rest, honey for cough\n" \
          "- Return if fever >101°F, worsening dyspnea, or symptoms >3 weeks"
  )
end

Visit.find_or_create_by!(patient_name: "Sam Okafor") do |v|
  v.provider_name = "Dr. Lena Ortiz"
  v.specialty = "Internal Medicine"
  v.occurred_at = 5.hours.ago
  v.status = "in_review"
  v.model_used = "llama3.1 (demo)"
  v.transcript = <<~TEXT
    Dr. Ortiz: Sam, your blood pressure log looks better. How are you feeling?
    Sam: Much better. No headaches since we changed the dose. I walk 30 minutes daily.
    Dr. Ortiz: Any dizziness, swelling, or cough?
    Sam: None.
    Dr. Ortiz: BP today 124/76 sitting, 126/78 standing. Weight 82 kg, down 1.5 kg.
    Good control on lisinopril 20 mg and HCTZ 12.5. Continue current meds, recheck
    labs in three months, low-sodium diet.
  TEXT
  v.note = soap_note.call(
    subjective: "Hypertension follow-up. No headaches, dizziness, edema, or cough " \
                "since dose change. Walks 30 minutes daily.",
    objective: "BP 124/76 sitting, 126/78 standing. Weight 82 kg (-1.5 kg).",
    assessment: "Essential hypertension, well controlled.",
    plan: "- Continue lisinopril 20 mg daily and HCTZ 12.5 mg daily\n" \
          "- Low-sodium diet, continue daily walks\n" \
          "- BMP in 3 months; routine follow-up in 3-4 months"
  )
end

Visit.find_or_create_by!(patient_name: "Priya N.") do |v|
  v.provider_name = "Dr. Sam Patel"
  v.specialty = "Pediatrics"
  v.occurred_at = 1.day.ago
  v.status = "draft"
  v.transcript = <<~TEXT
    Parent: She's had an ear tug and fussy nights since Tuesday. No fever at home.
    Dr. Patel: Exam: right tympanic membrane erythematous and bulging, decreased
    mobility. Left TM normal. No discharge. This is right acute otitis media.
    Given her age and severity, antibiotics today.
  TEXT
end

Setting.put("llm.provider", "openai") unless Setting.get("llm.provider")
