# Demo account for first launch. All people, cases and numbers are fictional.
# The password is random and printed once; it is not stored anywhere else.
email = "demo@openscribe.local"

unless User.exists?(email_address: email)
  password = SecureRandom.base58(16)
  User.transaction do
    user = User.create!(email_address: email, password: password)
    SampleVisits.create_for(user)
  end
  puts "Created #{email} with password: #{password}"
  puts "Save it now; it will not be shown again."
end
