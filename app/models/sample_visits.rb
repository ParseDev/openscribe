# Fictional first-run visits so a new account has something to explore.
# All people, cases and numbers are made up.
module SampleVisits
  module_function

  def create_for(user)
    Visit.transaction do
      attributes.map { |attrs| user.visits.create!(attrs) }
    end
  end

  def attributes
    [
      {
        patient_name: "Jordan Avery",
        provider_name: "Dr. Maya Chen",
        specialty: "Family Medicine",
        occurred_at: 2.hours.ago,
        status: "done",
        model_used: "gpt-4o-mini (demo)",
        transcript: <<~TEXT,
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
        note: soap_note(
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
      },
      {
        patient_name: "Priya N.",
        provider_name: "Dr. Sam Patel",
        specialty: "Pediatrics",
        occurred_at: 1.day.ago,
        status: "draft",
        transcript: <<~TEXT
          Parent: She's had an ear tug and fussy nights since Tuesday. No fever at home.
          Dr. Patel: Exam: right tympanic membrane erythematous and bulging, decreased
          mobility. Left TM normal. No discharge. This is right acute otitis media.
          Given her age and severity, antibiotics today.
        TEXT
      }
    ]
  end

  def soap_note(subjective:, objective:, assessment:, plan:)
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
end
